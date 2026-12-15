import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = 'http://localhost:4000';
// /auth/verify is a page of the app, so /auth is proxied route by route.
const paths = ['/api', '/auth/social', '/auth/methods', '/auth/email', '/auth/phone', '/auth/passkey', '/auth/password', '/auth/2fa', '/auth/logout', '/auth/step-up', '/auth/totp', '/auth/sessions', '/connections/', '/media/', '/oauth'];

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: Object.fromEntries(paths.map(p => [p, api])) },
});
