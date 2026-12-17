/**
 * The page's start. Before the app there is the person's code: it names the account whose setup the box keeps
 * (services/sync.ts). The code is asked for when this browser has none, the setup is put into localStorage, and
 * only then is the app itself loaded (app-main.tsx): its stores read their keys as their modules are loaded, so
 * they must find the account's setup there, not what the browser held before.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { AccountGate, gateUi } from './account/AccountGate';
import { boot } from './services/sync';

const gate = document.createElement('div');
gate.id = 'account-gate';
document.body.appendChild(gate);
ReactDOM.createRoot(gate).render(<AccountGate />);

void boot(gateUi)
  .then(() => import('./app-main'))
  .catch((err) => {
    console.error('OpenView could not start', err);
    const root = document.getElementById('root');
    if (root && !root.hasChildNodes()) {
      const note = document.createElement('div');
      note.setAttribute('data-testid', 'start-failed');
      note.style.cssText = 'display:flex;height:100%;align-items:center;justify-content:center;padding:24px;color:#8c8c8c;font:14px sans-serif;text-align:center';
      note.textContent = 'OpenView could not start. Reload the page.';
      root.appendChild(note);
    }
  });
