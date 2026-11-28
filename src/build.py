#!/usr/bin/env python3
"""Bygger fristående Sagoverkstaden: en fil att skicka + en installerbar webbapp (PWA). Återskapad 28 nov 2026."""
import os, sys, json
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'dist'); os.makedirs(os.path.join(OUT, 'app'), exist_ok=True)
SW_VERSION = 'sagor-v26'
app = open(os.path.join(HERE, 'sagoverkstaden.html'), encoding='utf-8').read()
shim = open(os.path.join(HERE, 'shim.js'), encoding='utf-8').read()
REPL = [
    ('Den här sagan skrevs utan AI, eftersom Claude inte går att nå här.', 'Den här sagan skrevs utan AI.'),
    ('Claude fick inte skriva den här gången', 'AI:n fick inte skriva den här gången'),
    ('Claude behöver vila en liten stund', 'AI-tjänsten behöver vila en liten stund'),
    ('Claude skriver om sagan.', 'AI:n skriver om sagan.'),
    ('Skicka gärna texten nedan till Claude, så går det att se exakt vad som hände.', 'Texten nedan visar vad som hände.'),
]
for a, b in REPL:
    if a not in app: sys.exit('saknas: ' + a)
    app = app.replace(a, b)
def page(pwa):
    head = ['<!doctype html>', '<html lang="sv">', '<head>', '<meta charset="utf-8">',
            '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,minimum-scale=1,user-scalable=no,viewport-fit=cover">',
            '<meta name="theme-color" content="#7c3a66">', '<style>html,body{margin:0;padding:0}</style>']
    if pwa:
        head += ['<meta property="og:title" content="Sagoverkstaden – godnattsagor som ni skapar själva">',
                 '<meta property="og:description" content="Välj bilder, så skrivs en ny saga som läses upp. Gratis app för hemskärmen.">',
                 '<meta property="og:image" content="https://martensondell-cmd.github.io/sagor/app/icon-512.png">',
                 '<meta property="og:url" content="https://martensondell-cmd.github.io/sagor/app/">',
                 '<meta name="description" content="Välj bilder, så skrivs en ny saga som läses upp.">',
                 '<link rel="manifest" href="manifest.webmanifest">', '<link rel="apple-touch-icon" href="icon-180.png">',
                 '<link rel="icon" href="icon-192.png">', '<meta name="apple-mobile-web-app-capable" content="yes">',
                 '<meta name="mobile-web-app-capable" content="yes">', '<meta name="apple-mobile-web-app-title" content="Sagor">',
                 '<meta name="apple-mobile-web-app-status-bar-style" content="default">']
    head += ['<script>\n' + shim + '\n</script>', '</head>', '<body>']
    body = app.replace('<title>Sagoverkstaden i Claude</title>', '<title>Sagoverkstaden app</title>' if pwa else '<title>Sagoverkstaden – fil att skicka</title>', 1)
    tail = ["<script>if('serviceWorker' in navigator&&/^https?:/.test(location.protocol))addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}))</script>"] if pwa else []
    return '\n'.join(head) + '\n' + body + '\n' + '\n'.join(tail) + '\n</body>\n</html>\n'
open(os.path.join(OUT, 'Sagoverkstaden.html'), 'w', encoding='utf-8').write(page(False))
open(os.path.join(OUT, 'app', 'index.html'), 'w', encoding='utf-8').write(page(True))
open(os.path.join(OUT, 'app', 'sw.js'), 'w').write("""const C='%s';
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(['./','index.html','manifest.webmanifest','icon-192.png','icon-512.png'])).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C&&k!=='sagor-asr-1'&&k!=='sagor-tts-2').map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET')return;
  const own=u.origin===location.origin,font=/fonts\\.(googleapis|gstatic)\\.com$/.test(u.hostname);if(!own&&!font)return;
  const big=own&&(u.pathname.includes('/asr/')?'sagor-asr-1':u.pathname.includes('/tts/')?'sagor-tts-2':'');
  if(big){e.respondWith(caches.open(big).then(c=>c.match(e.request).then(hit=>hit||fetch(e.request).then(r=>{if(r.ok)c.put(e.request,r.clone());return r}))));return}
  e.respondWith(fetch(e.request).then(r=>{if(r.ok){const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp))}return r}).catch(()=>caches.match(e.request).then(r=>r||caches.match('index.html'))))});
""" % SW_VERSION)
print('ok', os.path.getsize(os.path.join(OUT, 'Sagoverkstaden.html')))
