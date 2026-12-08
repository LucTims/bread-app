/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useState, useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { supabase, NATIVE_OAUTH_REDIRECT } from './supabase';
import { checkRealConnectivity } from './connectivity';

const handledOAuthUrls = new Set();

async function handleNativeOAuthCallback(rawUrl) {
    if (!rawUrl || !rawUrl.startsWith(NATIVE_OAUTH_REDIRECT)) return false;
    if (handledOAuthUrls.has(rawUrl)) return false;
    handledOAuthUrls.add(rawUrl);

    try {
        await Browser.close();
    } catch {
        // Ignorer si l'onglet Custom Tab est déjà fermé
    }

    try {
        const parsed = new URL(rawUrl);
        const queryParams = parsed.searchParams;
        const hashParams = new URLSearchParams(parsed.hash ? parsed.hash.replace(/^#/, '') : '');

        const authError =
            queryParams.get('error_description') ||
            hashParams.get('error_description') ||
            queryParams.get('error') ||
            hashParams.get('error');
        if (authError) {
            console.error('[Auth] Native OAuth callback error:', authError);
            return false;
        }

        const code = queryParams.get('code');
        if (code) {
            const { error } = await supabase.auth.exchangeCodeForSession(code);
            if (error) {
                console.error('[Auth] exchangeCodeForSession error:', error);
                return false;
            }
            return true;
        }

        const accessToken = hashParams.get('access_token') || queryParams.get('access_token');
        const refreshToken = hashParams.get('refresh_token') || queryParams.get('refresh_token');
        if (accessToken && refreshToken) {
            const { error } = await supabase.auth.setSession({
                access_token: accessToken,
                refresh_token: refreshToken,
            });
            if (error) {
                console.error('[Auth] setSession error:', error);
                return false;
            }
            return true;
        }
    } catch (err) {
        console.error('[Auth] Failed to process native OAuth callback:', err);
    }

    return false;
}

const AuthContext = createContext({});

// ─── LocalStorage session cache keys ────────────────────────
const CACHED_USER_KEY = 'bread_cached_user';
const CACHED_PROFILE_KEY = 'bread_cached_profile';

function getCachedUser() {
    try {
        const raw = localStorage.getItem(CACHED_USER_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch { return null; }
}

function getCachedProfile() {
    try {
        const raw = localStorage.getItem(CACHED_PROFILE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch { return null; }
}

function cacheUserSession(user, profile) {
    try {
        if (user) {
            localStorage.setItem(CACHED_USER_KEY, JSON.stringify({
                id: user.id,
                email: user.email,
                // Only cache essential fields — not tokens
            }));
        } else {
            localStorage.removeItem(CACHED_USER_KEY);
        }
        if (profile) {
            localStorage.setItem(CACHED_PROFILE_KEY, JSON.stringify(profile));
        } else {
            localStorage.removeItem(CACHED_PROFILE_KEY);
        }
    } catch { /* quota exceeded — ignore */ }
}

function clearCachedSession() {
    localStorage.removeItem(CACHED_USER_KEY);
    localStorage.removeItem(CACHED_PROFILE_KEY);
}

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [profile, setProfile] = useState(null);
    const [loading, setLoading] = useState(true);

    const fetchProfile = async (userId) => {
        if (!userId) { setProfile(null); return null; }
        try {
            const { data, error } = await supabase
                .from('profiles')
                .select('id, email, role, created_at, subscription_plan, subscription_end_date')
                .eq('id', userId)
                .single();
            if (error) { setProfile(null); return null; }
            setProfile(data);
            return data;
        } catch {
            // Network error — keep cached profile if available
            return null;
        }
    };

    useEffect(() => {
        let mounted = true;

        async function init() {
            try {
                // ── Offline-first: use cached session immediately ──
                const isOnline = await checkRealConnectivity();
                if (!isOnline) {
                    const cachedUser = getCachedUser();
                    const cachedProfile = getCachedProfile();
                    if (cachedUser) {
                        if (mounted) {
                            setUser(cachedUser);
                            setProfile(cachedProfile);
                            setLoading(false);
                        }
                        return; // Don't try network calls when offline or phantom
                    }
                    // No cached session and offline/phantom → loading done, no user
                    if (mounted) setLoading(false);
                    return;
                }

                // ── Online: try Supabase auth with a quick pre-fill from cache ──
                const cachedUser = getCachedUser();
                const cachedProfile = getCachedProfile();
                if (cachedUser && mounted) {
                    // Show the app immediately with cached data — Supabase verifies
                    // silently in the background instead of blocking every page load.
                    setUser(cachedUser);
                    setProfile(cachedProfile);
                    setLoading(false);
                }

                if (Capacitor.isNativePlatform()) {
                    try {
                        const launch = await CapApp.getLaunchUrl();
                        if (launch?.url) {
                            await handleNativeOAuthCallback(launch.url);
                        }
                    } catch (e) {
                        console.warn('[Auth] getLaunchUrl error:', e);
                    }
                }

                const { data: { session }, error } = await supabase.auth.getSession();
                if (error) {
                    console.error('[Auth] init error:', error);
                    // If we have a cached user, keep using it
                    if (!cachedUser && mounted) {
                        setUser(null);
                        setProfile(null);
                    }
            } else if (session?.user) {
                    if (mounted) setUser(session.user);
                    const prof = await fetchProfile(session.user.id);
                    // Cache the verified session
                    cacheUserSession(session.user, prof);
                    syncBoomBooksPurchases(session.user);
                } else {
                    // No session from Supabase — clear cache
                    if (mounted) {
                        setUser(null);
                        setProfile(null);
                    }
                    clearCachedSession();
                }
            } catch (err) {
                console.error('[Auth] init fatal error:', err);
                // On network failure, keep cached user if available
                const cachedUser = getCachedUser();
                if (cachedUser && mounted) {
                    setUser(cachedUser);
                    setProfile(getCachedProfile());
                }
            } finally {
                if (mounted) setLoading(false);
            }
        }

        init();

        const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
            if (!mounted) return;

            if (event === 'SIGNED_OUT' || (event === 'TOKEN_REFRESHED' && !session)) {
                setUser(null);
                setProfile(null);
                clearCachedSession();
                return;
            }

            const currentUser = session?.user ?? null;
            setUser(currentUser);
            
            if (currentUser) {
                fetchProfile(currentUser.id).then(prof => {
                    cacheUserSession(currentUser, prof);
                });
                syncBoomBooksPurchases(currentUser);
            } else {
                setProfile(null);
            }
        });

        let appUrlListener = null;
        if (Capacitor.isNativePlatform()) {
            CapApp.addListener('appUrlOpen', ({ url }) => {
                if (url) {
                    handleNativeOAuthCallback(url);
                }
            }).then(handle => {
                if (mounted) {
                    appUrlListener = handle;
                } else {
                    handle.remove();
                }
            }).catch(err => console.warn('[Auth] appUrlOpen listener error:', err));
        }

        return () => {
            mounted = false;
            subscription.unsubscribe();
            appUrlListener?.remove?.();
        };
    }, []);

    const syncBoomBooksPurchases = async (u = user) => {
        const targetUser = u || user;
        if (!targetUser?.id) return { success: false };
        try {
            const { data, error } = await supabase.rpc('sync_my_purchases');
            if (error) throw error;
            if (data && data.success === false) {
                return { success: false, error: new Error(data.error || 'Synchronisation échouée') };
            }
            return data || { success: true };
        } catch (e) {
            console.warn('[Auth] syncBoomBooksPurchases error:', e);
            return { success: false, error: e };
        }
    };

    const signIn = async (email, password) => {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (data?.user && !error) {
            const prof = await fetchProfile(data.user.id);
            cacheUserSession(data.user, prof);
            syncBoomBooksPurchases(data.user);
        }
        return { data, error };
    };

    const signOut = async () => {
        const { error } = await supabase.auth.signOut();
        if (!error) {
            setProfile(null);
            clearCachedSession();
            window.location.href = '/';
        }
        return { error };
    };

    return (
        <AuthContext.Provider value={{
            user, profile, loading,
            signIn, signOut,
            refreshProfile: () => user ? fetchProfile(user.id) : Promise.resolve(null),
            syncBoomBooksPurchases: (u) => syncBoomBooksPurchases(u),
        }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    return useContext(AuthContext);
}
