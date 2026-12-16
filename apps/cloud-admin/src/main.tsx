import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, getSavedTheme } from './theme';
import './styles.css';

applyTheme(getSavedTheme());

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
