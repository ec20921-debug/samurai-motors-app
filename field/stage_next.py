"""現場アプリ: 試し用の置き場（配信リポの field-next/）へ出す（2026-12-09）
本番（field/）はさわらない。決めた人の端末だけで先に試すための写し。
使い方: python field/stamp_build.py のあとに
        python field/stage_next.py <配信リポのフォルダ（samurai-motors-miniapp）>
本番と変える所は3つだけ:
  - おそうじ画面の宛先を、おそうじ側の試し用（samurai-osouji/next/）にする
  - Service Worker のキャッシュ名を別にする（同じ端末に本番と試し用が両方あっても、互いのキャッシュを消さない）
  - ホーム画面の名前に TEST を付ける（アイコンを見分けられるように）
リンクは勤務Bot から送る（v7-operations/FieldLink.gs の fieldTrialLinkSendMarked）。
"""
import io, os, shutil, sys

here = os.path.dirname(os.path.abspath(__file__))
dest = os.path.join(os.path.abspath(sys.argv[1]), 'field-next')
os.makedirs(dest, exist_ok=True)


def sub(text, old, new, count=1):
    assert text.count(old) == count, (old, text.count(old))
    return text.replace(old, new)


def read(name):
    return io.open(os.path.join(here, name), encoding='utf-8').read()


def write(name, text):
    io.open(os.path.join(dest, name), 'w', encoding='utf-8', newline='\n').write(text)


html = read('index.html')
html = sub(html, "var OSJ_URL = '../../samurai-osouji/';", "var OSJ_URL = '../../samurai-osouji/next/';")
html = sub(html, '<meta name="apple-mobile-web-app-title" content="Samurai">', '<meta name="apple-mobile-web-app-title" content="Samurai TEST">')
write('index.html', html)
write('sw.js', sub(read('sw.js'), "'sm-field-'", "'sm-fieldnext-'", 2))
man = read('manifest.webmanifest')
man = sub(man, '"name": "Samurai Motors 現場"', '"name": "Samurai Motors 現場 TEST"')
man = sub(man, '"short_name": "Samurai"', '"short_name": "Samurai TEST"')
write('manifest.webmanifest', man)
for name in ['outbox.js', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']:
    shutil.copyfile(os.path.join(here, name), os.path.join(dest, name))
print('staged ->', dest)
