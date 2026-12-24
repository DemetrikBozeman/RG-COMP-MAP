// @ts-expect-error plain ESM module shared with the server
import { geocodeSubject } from './server/geocode.mjs';
import { defineConfig, type Plugin } from 'vite';
import { resolve } from 'node:path';
import fs from 'node:fs';

/** `npm run dev` only: serves /map and the live-data API without sign-in.
 *  Production sign-in lives in server/index.mjs. */
function devRoutes(): Plugin {
  const live = resolve(__dirname, 'data/live');
  return {
    name: 'rg-maps-dev-routes',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://dev');
        if (url.pathname === '/map') { req.url = `/map.html${url.search}`; return next(); }
        if (url.pathname === '/api/session') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ email: 'dev@localhost', via: 'vite dev, no sign-in' })); return; }
        if (url.pathname === '/api/geocode') {
          res.setHeader('Content-Type', 'application/json');
          geocodeSubject(url.searchParams.get("q")).then((r: unknown) => res.end(JSON.stringify(r)), () => { res.statusCode = 502; res.end('{"error":"Geocoder unavailable","unavailable":true}'); });
          return;
        }
        if (url.pathname.startsWith('/api/data/')) {
          const name = url.pathname.slice('/api/data/'.length);
          if (!/^[a-z]+\.json$/.test(name) || !fs.existsSync(resolve(live, name))) { res.statusCode = 404; res.end(); return; }
          res.setHeader('Content-Type', 'application/json'); res.end(fs.readFileSync(resolve(live, name))); return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [devRoutes()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1300,
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        map: resolve(__dirname, 'map.html'),
        embed: resolve(__dirname, 'embed.html'),
        embedDemo: resolve(__dirname, 'embed-demo.html'),
        proof: resolve(__dirname, 'proof.html'),
      },
    },
  },
});
