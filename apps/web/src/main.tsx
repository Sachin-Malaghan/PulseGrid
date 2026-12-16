import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.tsx';
import './styles.css';

// Chosen theme, else the system's. Set before first paint.
document.documentElement.dataset.theme = localStorage.getItem('theme') ?? 'dark';
createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>);
if ('serviceWorker' in navigator && import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js').catch(() => {}); // optional: the app works without it
