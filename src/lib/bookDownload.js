import { supabase } from './supabase';

const BOOMBOOKS_DOWNLOAD_API = 'https://www.boombooks.shop/api/download';

/**
 * Télécharge le fichier binaire (Blob PDF ou EPUB) d'un livre BoomBooks.
 * 1. Passe en priorité par l'API sécurisée Cloudflare R2 de BoomBooks (https://www.boombooks.shop/api/download)
 * 2. Fallback sur l'Edge Function Supabase get-download-url
 * 3. Fallback historique sur Supabase Storage / URL directe
 */
export async function fetchBookBlob(bookId, book = null, onProgress = null) {
    const report = (pct) => {
        if (typeof onProgress === 'function') onProgress(pct);
    };

    // Récupérer le JWT de session courant (ou rafraîchir si besoin)
    let token = null;
    try {
        const { data: sessionData } = await supabase.auth.getSession();
        token = sessionData?.session?.access_token || null;
        if (!token) {
            const { data: refreshData } = await supabase.auth.refreshSession();
            token = refreshData?.session?.access_token || null;
        }
    } catch (e) {
        console.warn('[bookDownload] Session fetch warning:', e);
    }

    let signedUrl = null;
    let apiErrorMsg = null;
    let resolvedFilename = null;

    // 1. Priorité : API Cloudflare R2 (BoomBooks)
    if (token) {
        report(15);
        try {
            const res = await fetch(
                `${BOOMBOOKS_DOWNLOAD_API}?bookId=${encodeURIComponent(bookId)}&action=read`,
                {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                }
            );
            const data = await res.json().catch(() => ({}));
            if (res.ok && data?.download_url) {
                signedUrl = data.download_url;
                resolvedFilename = data.filename || null;
            } else if (res.status === 401 || res.status === 403 || res.status === 404) {
                apiErrorMsg = data?.error || null;
            }
        } catch (err) {
            console.warn('[bookDownload] R2 API failed, trying fallbacks:', err);
        }
    }

    // Télécharger le Blob depuis l'URL signée R2
    let blob = null;
    if (signedUrl) {
        report(35);
        try {
            const fileRes = await fetch(signedUrl);
            if (fileRes.ok) {
                blob = await fileRes.blob();
                report(75);
            } else {
                console.warn('[bookDownload] Signed R2 URL fetch status:', fileRes.status);
            }
        } catch (err) {
            console.warn('[bookDownload] Signed R2 URL fetch error:', err);
        }
    }

    // 2. Fallback : Edge Function Supabase get-download-url
    if (!blob && token) {
        try {
            const { data, error } = await supabase.functions.invoke('get-download-url', {
                body: { book_id: bookId, for_reading: true },
            });
            if (!error && data?.download_url) {
                const fileRes = await fetch(data.download_url);
                if (fileRes.ok) {
                    blob = await fileRes.blob();
                    report(75);
                }
            }
        } catch (err) {
            console.warn('[bookDownload] Edge Function fallback failed:', err);
        }
    }

    // 3. Fallback historique : Supabase Storage / URL directe
    if (!blob && book) {
        const rawPath = book.file_path || book.file_url || `pdfs/${bookId}.pdf`;
        const cleanPath = rawPath.replace(/^\/+/, '');
        try {
            if (cleanPath.startsWith('http://') || cleanPath.startsWith('https://')) {
                const r = await fetch(cleanPath);
                if (r.ok) blob = await r.blob();
            } else {
                const { data: directBlob, error: dlErr } = await supabase.storage.from('books').download(cleanPath);
                if (!dlErr && directBlob) {
                    blob = directBlob;
                } else {
                    const { data: sd } = await supabase.storage.from('books').createSignedUrl(cleanPath, 3600);
                    if (sd?.signedUrl) {
                        const r = await fetch(sd.signedUrl);
                        if (r.ok) blob = await r.blob();
                    }
                }
                if (!blob) {
                    const { data: b2Blob, error: b2Err } = await supabase.storage.from('books-pdfs').download(cleanPath);
                    if (!b2Err && b2Blob) blob = b2Blob;
                }
            }
        } catch (err) {
            console.warn('[bookDownload] Storage fallback failed:', err);
        }
    }

    if (!blob || blob.size === 0) {
        throw new Error(
            apiErrorMsg ||
            "Le fichier de ce livre n'est pas disponible pour le moment. Vérifiez votre connexion Internet et réessayez."
        );
    }

    // Détection fiable du format à partir des octets réels (PDF = %PDF, EPUB/ZIP = PK)
    const headBytes = await blob.slice(0, 16).arrayBuffer();
    const u8 = new Uint8Array(headBytes);
    const isPdf = u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46;
    const isZipEpub = u8[0] === 0x50 && u8[1] === 0x4B;

    let format;
    if (isZipEpub) {
        format = 'epub';
    } else if (isPdf) {
        format = 'pdf';
    } else {
        // Rejeter si on a reçu une page HTML ou une réponse JSON d'erreur au lieu du livre
        const preview = String.fromCharCode(...u8).trimStart();
        if (preview.startsWith('<') || preview.startsWith('{')) {
            throw new Error("Le fichier reçu est invalide ou inaccessible. Veuillez réessayer.");
        }
        const refName = (resolvedFilename || book?.file_path || book?.file_url || '').toLowerCase();
        format = (book?.format || '').toLowerCase() || (refName.endsWith('.epub') ? 'epub' : 'pdf');
    }

    return { blob, format, filename: resolvedFilename };
}
