# 옵시디언 스크랩 (휴대폰 웹앱)

안드로이드 크롬에서 **공유 → 옵시디언 스크랩**으로 링크를 보내면 Claude가 페이지를 읽어 요약·분류하고 옵시디언 노트로 저장하는 PWA입니다.

- 서버 없음: GitHub Pages로 정적 호스팅
- API 키는 각 휴대폰 브라우저에만 저장 (코드에 비밀 정보 없음)
- `src/` 가 원본, `app.js` 는 빌드 결과: `npx esbuild src/app.js --bundle --minify --format=iife --outfile=app.js`
- `api/resolve.js`: 단축주소(naver.me, share.google 등)를 실제 주소로 풀어 주는 Vercel 함수. 앱 설정의 "단축주소 풀기 도우미 주소"에 `https://<프로젝트>.vercel.app/api/resolve` 를 넣어 사용.
