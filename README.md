# 옵시디언 스크랩 (휴대폰 웹앱)

안드로이드 크롬에서 **공유 → 옵시디언 스크랩**으로 링크를 보내면 Claude가 페이지를 읽어 요약·분류하고 옵시디언 노트로 저장하는 PWA입니다.

- 서버 없음: GitHub Pages로 정적 호스팅
- API 키는 각 휴대폰 브라우저에만 저장 (코드에 비밀 정보 없음)
- `src/` 가 원본, `app.js` 는 빌드 결과: `npx esbuild src/app.js --bundle --minify --format=iife --outfile=app.js`
- `api/resolve.js`: 단축주소를 실제 주소로 풀어 줌. `api/read.js`: 페이지를 일반 브라우저처럼 열어 본문만 마크다운으로 뽑아 줌(Readability + Turndown). 둘 다 Vercel 함수.
- `api/inbox.js`: 보관함 (Upstash Redis). 휴대폰 앱이 링크를 넣고, 옵시디언 플러그인이 가져가 저장 후 결과를 기록.
- `plugin/`: 옵시디언 플러그인 "Scrap Inbox" (`src/plugin.js` 빌드: `npx esbuild src/plugin.js --bundle --format=cjs --platform=browser --target=es2020 --external:obsidian --outfile=plugin/main.js`). 루트의 `manifest.json`은 BRAT 설치용.
