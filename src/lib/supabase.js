import { createClient } from '@supabase/supabase-js'
import { Capacitor } from '@capacitor/core'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables')
}

export const NATIVE_OAUTH_REDIRECT = 'com.boomread.shop://login-callback'

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: Capacitor.isNativePlatform() ? 'pkce' : 'implicit',
    detectSessionInUrl: !Capacitor.isNativePlatform(),
    persistSession: true,
    autoRefreshToken: true,
  },
})

export async function getFreeBooks() {
    try {
        const { data } = await supabase
            .from('books')
            .select('id, title, author, cover_url, file_url, description')
            .eq('is_free', true)
            .ilike('title', '%devenez riche%')
            .order('created_at', { ascending: false })
            .limit(1);
        return data || [];
    } catch (e) {
        return [];
    }
}
