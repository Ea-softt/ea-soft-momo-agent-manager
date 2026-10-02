import React from 'react';
import ReactDOM from 'react-dom/client';
import { AuthGate } from './components/AuthGate';
import './account.css';

const root = ReactDOM.createRoot(document.getElementById('root')!);
root.render(<React.StrictMode><AuthGate /></React.StrictMode>);
