import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
// base 用相对路径 './'，使同一份构建产物既能部署到 GitHub Pages 子路径 (/canteen-sim/)，
// 也能被 npm 包内置的本地静态服务器在根路径 (/) 下正确加载资源。
export default defineConfig({
  plugins: [react()],
  base: './',
})
