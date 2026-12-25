import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const deployment = process.env.VERCEL_ENV;
  if (deployment === 'preview' || deployment === 'production') {
    const staging = deployment === 'preview';
    const expected = staging ? 'https://api-staging.yamu.taxi' : 'https://api.yamu.taxi';
    if (env.VITE_APP_ENV !== (staging ? 'staging' : 'production') ||
        env.VITE_API_URL !== expected || !env.VITE_SUPABASE_URL?.startsWith('https://') ||
        !env.VITE_SUPABASE_PUBLISHABLE_KEY) {
      throw new Error('Configure this Vercel environment with its matching API and Supabase project.');
    }
  }
  const build = {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/@supabase')) return 'supabase';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react-vendor';
        },
      },
    },
  };
  if (env.VITE_APP_ENV !== 'staging' || env.VITE_API_URL !== 'https://api-staging.yamu.taxi') return { build, server: { host: '127.0.0.1' } };

  return {
    build,
    server: {
      host: '127.0.0.1',
      proxy: {
        '/v1/': {
          target: 'https://api-staging.yamu.taxi',
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyReq', (outgoing, incoming) => {
              const token = incoming.headers.authorization;
              if (token?.startsWith('Bearer ')) {
                outgoing.setHeader('x-vercel-trusted-oidc-idp-token', token.slice(7));
              }
            });
          },
        },
      },
    },
  };
});
