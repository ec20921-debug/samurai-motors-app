# -*- coding: utf-8 -*-
"""
教育アプリ（NYUMON・DOJO）の本体 HTML から、夜の学習の通知（StudyNightly.gs）で使う
「ページの日本語の名前」と「問題文・正しい答え」の対応表 TrainingNames.gs を作る（2026-12-12）。

使い方（本体の版が変わったら作り直す。本体は五木田さん作・ここでは読むだけ）:
  PYTHONUTF8=1 python v7-operations/training_names_gen.py <NYUMON.html> <DOJO.html> > v7-operations/TrainingNames.gs

- 本体は変えない。HTML の中の `const DATA = {...}` を読むだけ
- 対応表に無いページ・問題は、GAS の側で「記録の名前のまま」か、教育アプリの記録の「問題」タブで補う
- .py は clasp push されない（scriptExtensions は .js/.gs だけ）
"""
import json
import re
import sys

# 本体の画面の名前（UI の日本語。ページの記録 PAGE-<view> の <view>）
VIEW_JA = {
    'home': 'ホーム', 'service': '学ぶ順番', 'learn': '学習', 'stamp': 'スタンプ', 'basic': '基本',
    'safety': '安全と判定', 'assist': 'アシスタントの仕事', 'tools': 'これ何？（道具・薬）', 'words': '言葉（用語）',
    'help': '困ったとき', 'wash': 'SAMURAI WASH の手順', 'test': 'テスト', 'license': 'ライセンス', 'ron': 'ロンさんに教わる',
    'materials': '専門知識（MATERIALS）', 'guide': '使い方の案内', 'cases': '事例', 'search': 'さがす', 'settings': '設定',
}
# アシストの流れ・サービスの短い名前
SVC_JA = {'GLASS': 'ガラス', 'HL': 'ヘッドライト', 'MG': 'マジック', 'PL': 'ポリッシュ', 'DP': 'ディープポリッシュ', 'RP': 'リペア'}
# 手順の id の頭文字 → どのサービスの手順か
STEP_SVC = {'S': 'WASH', 'G': 'ガラス', 'H': 'ヘッドライト', 'M': 'マジック', 'P': 'ポリッシュ', 'D': 'ディープポリッシュ', 'R': 'リペア'}
SHELF_JA = {'glass': 'ガラス', 'hl': 'ヘッドライト', 'pl': 'ポリッシュ', 'dp': 'ディープポリッシュ',
            'science': '科学のきほん', 'common': '共通', 'wash': 'WASH', 'body': 'ボディ'}


def data_of(path):
    s = open(path, encoding='utf-8').read()
    i = s.find('const DATA = ')
    if i < 0:
        raise SystemExit('DATA が見つかりません: ' + path)
    d, _ = json.JSONDecoder().raw_decode(s[i + len('const DATA = '):])
    ver = re.search(r'const\s+(?:APP_)?VER(?:SION)?\s*=\s*"([^"]+)"', s)
    return d, (ver.group(1) if ver else '')


def jp(o):
    if isinstance(o, dict):
        return str(o.get('jp') or '').strip()
    return str(o or '').strip()


def add_steps(pages, steps):
    for st in steps or []:
        sid = str(st.get('id') or '')
        if not sid:
            continue
        svc = STEP_SVC.get(sid[:1], '')
        pages.setdefault(sid, (svc + 'の手順' if svc else '手順') + '「' + jp(st.get('title')) + '」')


def collect(d, pages, qs):
    for v, ja in VIEW_JA.items():
        pages.setdefault('PAGE-' + v, ja)
    for key in ('steps', 'glass', 'hl', 'mg', 'pl', 'dp', 'rp'):
        if isinstance(d.get(key), list):
            add_steps(pages, d[key])
    for k, t in (d.get('tools') or {}).items():
        pages.setdefault('PAGE-tool-' + k, '道具「' + jp(t) + '」')
    for k, w in (d.get('words') or {}).items():
        pages.setdefault('PAGE-word-' + k, '言葉「' + jp(w) + '」')
    for f in d.get('aflow') or []:
        code = f.get('code')
        name = SVC_JA.get(code, code)
        pages.setdefault('PAGE-aflow-' + code, 'アシストの流れ「' + name + '」')
        for n, st in enumerate(f.get('steps') or []):
            pages.setdefault('AF-' + code + '-' + str(st.get('id') or ''), 'アシストの流れ「' + name + '」' + str(n + 1) + '「' + jp(st.get('title')) + '」')
        for n, q in enumerate((d.get('aqz') or {}).get(code) or []):
            add_q(qs, 'AFQ-' + code + '-' + str(n + 1), q)
    mats = d.get('materials') or {}
    for sh in mats.get('shelves') or []:
        pages.setdefault('PAGE-shelf-' + sh.get('k', ''), '専門知識の棚「' + jp(sh.get('label')) + '」')
    for k, ja in SHELF_JA.items():
        pages.setdefault('PAGE-shelf-' + k, '専門知識の棚「' + ja + '」')
    for p in mats.get('pages') or []:
        pages.setdefault('PAGE-mat-' + str(p.get('id') or ''), '専門知識「' + jp(p.get('title')) + '」')
    for c in d.get('cases') or []:
        pages.setdefault(str(c.get('id') or ''), '事例「' + jp(c.get('title')) + '」')
    # 問題（id があるものだけ。NYUMON の Q-… は本体では id が後から付くので、GAS 側で「問題」タブから補う）
    walk_q(d.get('quiz'), qs)
    basic = d.get('basic')
    if isinstance(basic, dict):
        for v in basic.values():
            walk_q(v, qs)


def walk_q(o, qs):
    if isinstance(o, list):
        for x in o:
            walk_q(x, qs)
    elif isinstance(o, dict):
        if o.get('id') and o.get('q') and o.get('opts'):
            add_q(qs, str(o['id']), o)
        else:
            for v in o.values():
                if isinstance(v, (list, dict)):
                    walk_q(v, qs)


def add_q(qs, qid, q):
    ok = [x for x in (q.get('opts') or []) if isinstance(x, dict) and x.get('ok')]
    text = jp(q.get('q'))
    if text:
        qs.setdefault(qid, [text, jp(ok[0]) if ok else ''])


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    pages, qs, vers = {}, {}, []
    for path in sys.argv[1:3]:
        d, ver = data_of(path)
        vers.append(path.replace('\\', '/').split('/')[-1] + (' ' + ver if ver else ''))
        collect(d, pages, qs)
    pages = {k: v for k, v in pages.items() if k and v and not v.endswith('「」')}
    out = []
    out.append('/**')
    out.append(' * TrainingNames.gs — 教育アプリ（NYUMON・DOJO）の「ページの日本語の名前」と「問題文・正しい答え」（自動で作ったファイル・手で直さない）')
    out.append(' * 作り方：PYTHONUTF8=1 python v7-operations/training_names_gen.py <NYUMON.html> <DOJO.html> > v7-operations/TrainingNames.gs')
    out.append(' * 元：' + ' ／ '.join(vers))
    out.append(' * 使う所：StudyNightly.gs（夜の学習の通知）。ここに無いものは「問題」タブで補うか、記録の名前のまま出す')
    out.append(' */')
    out.append('const TRAINING_PAGE_JA_ = ' + json.dumps(dict(sorted(pages.items())), ensure_ascii=False, indent=0) + ';')
    out.append('')
    out.append('/** 問題の id → [問題文, 正しい答え] */')
    out.append('const TRAINING_Q_JA_ = ' + json.dumps(dict(sorted(qs.items())), ensure_ascii=False, indent=0) + ';')
    sys.stdout.write('\n'.join(out) + '\n')
    sys.stderr.write('pages=%d questions=%d\n' % (len(pages), len(qs)))


if __name__ == '__main__':
    main()
