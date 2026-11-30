import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import VisitApp from './visit/VisitApp.tsx'

// React Three Fiber disposes the WebGL context during StrictMode's development cleanup.
const showSimulation = new URLSearchParams(window.location.search).get('view') === 'simulation'

createRoot(document.getElementById('root')!).render(
  showSimulation ? <VisitApp /> : <StrictMode><VisitApp /></StrictMode>,
)
