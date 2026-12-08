import { useState, useEffect, useRef, useCallback } from 'react';
import { Camera, Edit2, EyeSlash, Eye, Lock, Export, ArrowRight2, Logout, Setting2, SecurityUser, Shop, Book1, DocumentDownload, Refresh2 } from 'iconsax-react';
import { useAuth } from '../lib/AuthContext';
import { useNavigate } from 'react-router-dom';
import { supabase, getFreeBooks } from '../lib/supabase';
import { getAllOfflineBooks, getStorageUsage, formatSize } from '../lib/offlineStore';

export default function Profile() {
    const { user, profile, signOut, syncBoomBooksPurchases } = useAuth();
    const navigate = useNavigate();
    const fileInputRef = useRef(null);
    const [stats, setStats] = useState({ booksOwned: 0, booksOffline: 0 });
    const [readingStats, setReadingStats] = useState({ pages: 0, streak: 0, longestStreak: 0 });
    const [hideStats, setHideStats] = useState(localStorage.getItem('bread_hide_stats') === 'true');
    const [storage, setStorage] = useState({ totalBytes: 0, bookCount: 0 });
    const [avatarUrl, setAvatarUrl] = useState(null);
    const [bio, setBio] = useState('');
    const [name, setName] = useState('');
    const [editingBio, setEditingBio] = useState(false);
    const [editingName, setEditingName] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [syncing, setSyncing] = useState(false);

    const loadProfileStats = useCallback(async () => {
        if (!user) return;
        try {
            const { data: profileData } = await supabase
                .from('profiles').select('total_pages_read, current_streak, longest_streak').eq('id', user.id).single();
            if (profileData) {
                setReadingStats({
                    pages: profileData.total_pages_read || 0,
                    streak: profileData.current_streak || 0,
                    longestStreak: profileData.longest_streak || 0
                });
            }

            const { data: access } = await supabase
                .from('user_book_access').select('book_id').eq('user_id', user.id);

            const { data: orders } = await supabase.from('orders')
                .select('id, order_items(book_id)')
                .eq('user_id', user.id).eq('status', 'paid');

            const bookIds = new Set();
            (access || []).forEach(a => bookIds.add(a.book_id));
            (orders || []).forEach(o => o.order_items?.forEach(oi => {
                if (oi.book_id) bookIds.add(oi.book_id);
            }));

            const freeBooks = await getFreeBooks();
            freeBooks.forEach(fb => bookIds.add(fb.id));

            const totalOwned = bookIds.size;

            const offBooks = await getAllOfflineBooks();
            const storageInfo = await getStorageUsage();
            setStats({ booksOwned: totalOwned, booksOffline: offBooks.length });
            setStorage(storageInfo);
        } catch (err) { console.error('Profile stats error:', err); }
    }, [user]);

    const handleSyncBoomBooks = async () => {
        if (syncing) return;
        setSyncing(true);
        try {
            const res = await syncBoomBooksPurchases?.(user);
            await loadProfileStats();
            if (res && res.success === false) {
                alert("Erreur lors de la synchronisation. Vérifiez votre connexion Internet.");
            } else {
                const added = res?.books_synced || 0;
                alert(added > 0 ? `${added} nouveau(x) livre(s) synchronisé(s) depuis BoomBooks !` : "Vos achats BoomBooks sont déjà parfaitement à jour.");
            }
        } catch (e) {
            console.error('Sync error:', e);
            alert("Erreur lors de la synchronisation.");
        } finally {
            setSyncing(false);
        }
    };

    useEffect(() => {
        if (!user) return;
        
        const timer = setTimeout(() => {
            // Load avatar and bio from user_metadata
            setAvatarUrl(user.user_metadata?.avatar_url || null);
            setBio(user.user_metadata?.bio || '');
            setName(user.user_metadata?.full_name || user.user_metadata?.name || '');
            loadProfileStats();
        }, 0);

        return () => clearTimeout(timer);
    }, [user, loadProfileStats]);

    const initial = (user?.user_metadata?.full_name || user?.email || 'U').charAt(0).toUpperCase();
    const displayName = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split('@')[0] || 'Utilisateur';

    const handleAvatarUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
            alert("La photo ne doit pas dépasser 2 Mo.");
            return;
        }
        setUploading(true);
        try {
            const ext = file.name.split('.').pop().toLowerCase();
            const filePath = `avatars/${user.id}.${ext}`;
            
            // Remove old avatar if exists (different extension)
            try {
                const { data: list } = await supabase.storage.from('covers').list('avatars', { search: user.id });
                if (list?.length) {
                    const toDelete = list.filter(f => f.name !== `${user.id}.${ext}`).map(f => `avatars/${f.name}`);
                    if (toDelete.length) await supabase.storage.from('covers').remove(toDelete);
                }
            } catch { /* ignore cleanup errors */ }

            const { error: uploadErr } = await supabase.storage
                .from('covers')
                .upload(filePath, file, { 
                    upsert: true, 
                    contentType: file.type,
                    cacheControl: '3600'
                });
            
            if (uploadErr) throw uploadErr;
            
            const { data: { publicUrl } } = supabase.storage.from('covers').getPublicUrl(filePath);
            
            // Cache-bust so the new image shows immediately
            const finalUrl = publicUrl + '?t=' + Date.now();
            
            await supabase.auth.updateUser({ data: { avatar_url: finalUrl } });
            await supabase.from('profiles').update({ avatar_url: finalUrl }).eq('id', user.id);
            setAvatarUrl(finalUrl);
        } catch (err) {
            console.error('Avatar upload error:', err);
            alert("Erreur: " + (err.message || "Impossible de télécharger la photo."));
        } finally {
            setUploading(false);
        }
    };

    const handleSaveBio = async () => {
        try {
            await supabase.auth.updateUser({ data: { bio } });
            setEditingBio(false);
        } catch (err) {
            console.error('Bio save error:', err);
        }
    };

    const handleSaveName = async () => {
        try {
            await supabase.auth.updateUser({ data: { full_name: name } });
            await supabase.from('profiles').update({ full_name: name }).eq('id', user.id);
            setEditingName(false);
        } catch (err) {
            console.error('Name save error:', err);
        }
    };

    const toggleHideStats = () => {
        const newVal = !hideStats;
        setHideStats(newVal);
        localStorage.setItem('bread_hide_stats', newVal);
    };

    return (
        <div style={{ paddingBottom: 'var(--space-8)' }}>
            {/* Header / Avatar */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 'var(--space-6)', marginTop: 'var(--space-4)' }}>
                <div style={{ position: 'relative', marginBottom: 'var(--space-4)' }}>
                    <div style={{
                        width: 100, height: 100, borderRadius: '50%', overflow: 'hidden',
                        border: '3px solid var(--color-primary)', boxShadow: 'var(--shadow-md)'
                    }}>
                        {avatarUrl ? (
                            <img src={avatarUrl} alt="Avatar" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : (
                            <div style={{ width: '100%', height: '100%', backgroundColor: 'var(--color-primary)', color: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 36, fontWeight: 'bold' }}>
                                {initial}
                            </div>
                        )}
                    </div>
                    {/* Camera button overlay */}
                    <button 
                        onClick={() => fileInputRef.current?.click()}
                        disabled={uploading}
                        style={{
                            position: 'absolute', bottom: 0, right: 0,
                            width: 32, height: 32, borderRadius: '50%',
                            background: 'var(--color-primary)', border: '2px solid var(--color-bg)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            cursor: 'pointer', boxShadow: 'var(--shadow-md)'
                        }}
                    >
                        {uploading
                            ? <div className="spinner" style={{ width: 14, height: 14, borderWidth: 2, borderTopColor: '#000', borderColor: 'rgba(0,0,0,0.3)' }} />
                            : <Camera size={16} color="#000" variant="Linear" />
                        }
                    </button>
                    <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleAvatarUpload} />
                </div>
                
                {/* Name / Display Name */}
                {editingName ? (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 4 }}>
                        <input 
                            value={name} 
                            onChange={(e) => setName(e.target.value)}
                            placeholder="Votre nom"
                            style={{ 
                                padding: '6px 12px', borderRadius: 'var(--radius-md)', 
                                border: '1px solid var(--color-primary)', background: 'var(--color-surface)', 
                                color: 'var(--color-text)', textAlign: 'center', fontSize: 'var(--text-xl)', fontWeight: 700 
                            }}
                        />
                        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                            <button className="btn btn-sm btn-primary" onClick={handleSaveName}>Enregistrer</button>
                            <button className="btn btn-sm btn-outline" onClick={() => { setEditingName(false); setName(user?.user_metadata?.full_name || ''); }}>Annuler</button>
                        </div>
                    </div>
                ) : (
                    <h2 style={{ fontSize: 'var(--text-2xl)', fontWeight: 700, marginBottom: 4, textAlign: 'center', display: 'flex', alignItems: 'center', gap: 8 }}>
                        {displayName}
                        <button className="btn-ghost" onClick={() => setEditingName(true)} style={{ padding: 4, color: 'var(--color-text-muted)' }}>
                            <Edit2 size={18} color="currentColor" variant="Linear" />
                        </button>
                    </h2>
                )}
                
                <p style={{ color: 'var(--color-text-muted)', marginBottom: 12, fontSize: 'var(--text-sm)' }}>{user?.email}</p>

                {/* Bio / Description */}
                {editingBio ? (
                    <div style={{ width: '100%', maxWidth: 300 }}>
                        <textarea
                            value={bio}
                            onChange={(e) => setBio(e.target.value)}
                            placeholder="Décrivez-vous en quelques mots..."
                            maxLength={120}
                            style={{
                                width: '100%', padding: '10px 14px', borderRadius: 'var(--radius-md)',
                                background: 'var(--color-surface)', border: '1px solid var(--color-border)',
                                color: 'var(--color-text)', fontSize: 'var(--text-sm)',
                                resize: 'none', height: 70, fontFamily: 'inherit'
                            }}
                        />
                        <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'center' }}>
                            <button className="btn btn-sm btn-primary" onClick={handleSaveBio}>Enregistrer</button>
                            <button className="btn btn-sm btn-outline" onClick={() => { setEditingBio(false); setBio(user?.user_metadata?.bio || ''); }}>Annuler</button>
                        </div>
                    </div>
                ) : (
                    <button onClick={() => setEditingBio(true)} style={{
                        color: bio ? 'var(--color-text-muted)' : 'var(--color-primary)',
                        fontSize: 'var(--text-sm)', background: 'none', border: 'none',
                        cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4,
                        maxWidth: 280, textAlign: 'center', lineHeight: 1.4
                    }}>
                        {bio || (
                            <>
                                <Edit2 size={14} color="currentColor" variant="Linear" />
                                Ajouter une description
                            </>
                        )}
                    </button>
                )}
            </div>

            {/* Gamification / Sunk Cost Stats */}
            <div className="card" style={{ padding: 'var(--space-5)', marginBottom: 'var(--space-4)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                    <h3 style={{ fontSize: 'var(--text-lg)', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="material-symbols-outlined" style={{ color: 'var(--color-primary)' }}>local_fire_department</span>
                        Mes Statistiques de Lecture
                    </h3>
                    <button onClick={toggleHideStats} style={{
                        background: 'none', border: 'none', color: 'var(--color-text-muted)',
                        cursor: 'pointer', display: 'flex', alignItems: 'center', padding: 4
                    }}>
                        {hideStats
                            ? <EyeSlash size={20} color="currentColor" variant="Linear" />
                            : <Eye size={20} color="currentColor" variant="Linear" />
                        }
                    </button>
                </div>

                {hideStats ? (
                    <div style={{ textAlign: 'center', padding: '16px 0', color: 'var(--color-text-muted)' }}>
                        <div style={{ display: 'flex', justifyContent: 'center', opacity: 0.5, marginBottom: 8 }}>
                            <Lock size={32} color="currentColor" variant="Linear" />
                        </div>
                        <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>Vos statistiques sont masquées</p>
                    </div>
                ) : (
                    <div style={{ display: 'flex', justifyContent: 'space-between', textAlign: 'center' }}>
                        <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 'var(--text-3xl)', fontWeight: 800, color: 'var(--color-text)' }}>{readingStats.streak}</div>
                            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, color: 'var(--color-text-muted)', marginTop: 4 }}>SÉRIE (JOURS)</div>
                        </div>
                        <div style={{ width: 1, background: 'var(--color-border)', margin: '0 10px' }} />
                        <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 'var(--text-3xl)', fontWeight: 800, color: 'var(--color-text)' }}>{readingStats.pages}</div>
                            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, color: 'var(--color-text-muted)', marginTop: 4 }}>PAGES LUES</div>
                        </div>
                        <div style={{ width: 1, background: 'var(--color-border)', margin: '0 10px' }} />
                        <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 'var(--text-3xl)', fontWeight: 800, color: 'var(--color-primary)' }}>{readingStats.longestStreak}</div>
                            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, color: 'var(--color-text-muted)', marginTop: 4 }}>RECORD</div>
                        </div>
                    </div>
                )}
            </div>

            {/* Stats */}
            <div style={{ display: 'flex', gap: 'var(--space-4)', marginBottom: 'var(--space-8)' }}>
                <div className="card" style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-6) var(--space-4)' }}>
                    <Book1 size={28} color="var(--color-primary)" variant="Linear" style={{ marginBottom: 8 }} />
                    <h3 style={{ fontSize: 'var(--text-3xl)', fontWeight: 700, lineHeight: 1 }}>{stats.booksOwned}</h3>
                    <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, color: 'var(--color-text-muted)', marginTop: 4 }}>LIVRES ACHETÉS</p>
                </div>
                <div className="card" style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-6) var(--space-4)' }}>
                    <DocumentDownload size={28} color="var(--color-primary)" variant="Linear" style={{ marginBottom: 8 }} />
                    <h3 style={{ fontSize: 'var(--text-3xl)', fontWeight: 700, lineHeight: 1 }}>{stats.booksOffline}</h3>
                    <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, color: 'var(--color-text-muted)', marginTop: 4 }}>HORS-LIGNE</p>
                </div>
            </div>

            {/* Storage */}
            {storage.totalBytes > 0 && (
                <div className="card" style={{ padding: 'var(--space-5)', marginBottom: 'var(--space-8)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                        <span style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>Stockage local</span>
                        <span style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-muted)' }}>{formatSize(storage.totalBytes)}</span>
                    </div>
                    <div className="storage-bar">
                        <div className="storage-fill" style={{ width: `${Math.min(100, (storage.totalBytes / (500 * 1024 * 1024)) * 100)}%` }} />
                    </div>
                </div>
            )}

            {/* Links */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-12)' }}>
                {(() => {
                    const profileLinks = [];
                    if (profile?.role === 'admin') {
                        profileLinks.push({
                            icon: SecurityUser,
                            label: "Console d'Administration",
                            sub: "Statistiques, installations PWA & données réelles",
                            action: () => navigate('/admin')
                        });
                    }
                    profileLinks.push(
                        { 
                            icon: Refresh2, 
                            label: 'Synchroniser avec BoomBooks', 
                            sub: syncing ? 'Synchronisation en cours...' : 'Rapatrier vos achats et livres récents', 
                            action: handleSyncBoomBooks 
                        },
                        { icon: Setting2, label: 'Paramètres du compte', action: () => navigate('/settings') },
                        { icon: Book1, label: 'Ma Bibliothèque', action: () => navigate('/library') },
                        { icon: Shop, label: 'Acheter des livres', sub: 'boombooks.shop', action: () => window.open('https://boombooks.shop', '_blank'), endIcon: Export },
                    );
                    return profileLinks.map((item, i) => {
                        const ItemIcon = item.icon;
                        const EndIcon = item.endIcon || ArrowRight2;
                        return (
                            <div key={i} className="card" style={{ padding: 'var(--space-5)', display: 'flex', alignItems: 'center', cursor: 'pointer' }} onClick={item.action}>
                                <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'var(--color-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginRight: 'var(--space-4)' }}>
                                    <ItemIcon size={20} color="var(--color-text-muted)" variant="Linear" />
                                </div>
                                <div style={{ flex: 1 }}>
                                    <h4 style={{ fontSize: 'var(--text-base)', fontWeight: 600 }}>{item.label}</h4>
                                    {item.sub && <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-muted)' }}>{item.sub}</p>}
                                </div>
                                <EndIcon size={20} color="var(--color-text-muted)" variant="Linear" />
                            </div>
                        );
                    });
                })()}
            </div>

            <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: 'var(--space-8)', display: 'flex', justifyContent: 'center' }}>
                <button className="btn btn-outline" style={{ borderColor: 'var(--color-border)', width: '80%' }} onClick={signOut}>
                    <Logout size={18} color="var(--color-danger)" variant="Linear" />
                    <span style={{ color: 'var(--color-danger)', fontWeight: 600, letterSpacing: 1, fontSize: 12, marginLeft: 8 }}>SE DÉCONNECTER</span>
                </button>
            </div>
        </div>
    );
}
