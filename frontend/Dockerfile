# 개발 모드 (Vite watch) — dev.pixel.caadiq.co.kr
FROM node:22-alpine
WORKDIR /app
# 컨테이너 볼륨 마운트에서 inotify가 간헐적으로 어긋나는 것 대비 폴링 감시
ENV PORT=80 API_TARGET=http://pixel-backend:3000 CHOKIDAR_USEPOLLING=1 CHOKIDAR_INTERVAL=400
EXPOSE 80
# 개발 네트워크(<프로젝트>-web-dev)는 외부 통신이 막혀 있어 여기서 npm install 을 하지 않는다.
# 패키지를 추가·갱신할 때는 임시 컨테이너로 설치한다 (/docker/CLAUDE.md 의 '개발 서버 패키지 설치').
CMD ["npm", "run", "dev"]
