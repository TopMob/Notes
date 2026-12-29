import type { Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Emit after Vite's HTML plugin so a changed entry, lazy chunk, icon or
// service worker always gets a separate cache. Never enumerate the web root.
export function offlineShell(): Plugin {
  return {
    name: 'notes-offline-shell',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const worker = readFileSync(resolve('scripts/notes-sw.js'), 'utf8');
      const hash = createHash('sha256').update(worker);
      const urls: string[] = [];
      for (const [file, item] of Object.entries(bundle)) {
        if (file !== 'index.html' && !/^assets\/[^/]+\.(js|css|woff2|svg|png)$/.test(file)) continue;
        urls.push('/' + file);
        hash.update(file).update(item.type === 'chunk' ? item.code : item.source);
      }
      if (!urls.includes('/index.html')) this.error('Missing app entry point');
      for (const file of ['manifest.webmanifest', 'notes-192.png', 'notes-512.png']) {
        urls.push('/' + file);
        hash.update(readFileSync(resolve('public', file)));
      }
      for (const family of ['inter', 'jetbrains-mono']) {
        this.emitFile({ type:'asset', fileName:'licenses/' + family + '.txt',
          source:readFileSync(resolve('node_modules/@fontsource-variable', family, 'LICENSE')) });
      }
      this.emitFile({
        type: 'asset', fileName: 'sw.js',
        source: worker.replace('__VERSION__', hash.digest('hex').slice(0, 20))
          .replace('__STATIC_URLS__', JSON.stringify(urls)),
      });
    },
  };
}
