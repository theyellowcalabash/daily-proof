// Where the app gets its data: Supabase on the real site, or a small local server in the demo.
import { createClient, type RealtimeChannel } from '@supabase/supabase-js';

export interface GroupEvent { kind: 'done' | 'request' | 'update'; userId?: string; date?: string }

interface Backend {
  /** Where the app's own server is. */
  api: string;
  /** What video links are relative to. */
  files: string;
  headers: Record<string, string>;
  /** Proof of who is signed in, or null. */
  token(): Promise<string | null>;
  signOut(): Promise<void>;
  /** Calls `hear` on every change in a group, and `caughtUp` after a lost connection comes back. Returns a way to stop. */
  listen(groupId: string, hear: (event: GroupEvent) => void, caughtUp: () => void): () => void;
}

export const isDemo = import.meta.env.MODE === 'demo';
const { VITE_SUPABASE_URL: url, VITE_SUPABASE_KEY: key } = import.meta.env;

export const supabase = isDemo ? null! : createClient(url, key, { auth: { detectSessionInUrl: false } });

function onSupabase(): Backend {
  let closing: Promise<unknown> = Promise.resolve(); // a channel can only be opened again once it has fully closed
  return {
    api: `${url}/functions/v1/api`,
    files: url,
    headers: { apikey: key },
    token: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
    signOut: async () => { await supabase.auth.signOut({ scope: 'local' }); },
    listen(groupId, hear, caughtUp) {
      let channel: RealtimeChannel | null = null;
      let stopped = false;
      let gap = false; // whether something may have been missed
      const open = async () => {
        await closing;
        await supabase.realtime.setAuth();
        if (stopped) return;
        channel = supabase.channel(`group:${groupId}`, { config: { private: true } });
        channel.on('broadcast', { event: 'change' }, ({ payload }) => hear(payload as GroupEvent)).subscribe((status) => {
          if (status === 'SUBSCRIBED' && gap) caughtUp();
          gap = status !== 'SUBSCRIBED';
        });
      };
      open().catch((e: unknown) => console.warn('No live updates:', e));
      return () => {
        stopped = true;
        if (channel) closing = supabase.removeChannel(channel);
      };
    },
  };
}

function onDemoServer(): Backend {
  return {
    api: '/api',
    files: '',
    headers: {},
    token: async () => sessionStorage.getItem('demo-person'),
    signOut: async () => sessionStorage.removeItem('demo-person'),
    listen(groupId, hear, caughtUp) {
      const source = new EventSource(`/demo/events/${groupId}`);
      let connected = false;
      source.onopen = () => {
        if (connected) caughtUp();
        connected = true;
      };
      source.onmessage = (message) => hear(JSON.parse(message.data));
      return () => source.close();
    },
  };
}

export const backend = isDemo ? onDemoServer() : onSupabase();
