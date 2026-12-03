import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router'
import RootPage from './app/RootPage'
import { registerPWA } from './app/pwa'
import { NotificationProvider } from './components/ui/notifications'
import './styles/app.css'

const client = new QueryClient()
void registerPWA().catch((error) => console.warn('Folio Service Worker 初始化失败', error))
createRoot(document.getElementById('root')!).render(
  <StrictMode><BrowserRouter><QueryClientProvider client={client}><NotificationProvider><RootPage /></NotificationProvider></QueryClientProvider></BrowserRouter></StrictMode>,
)
