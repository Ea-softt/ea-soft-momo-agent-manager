import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { db } from './database/database';
import { createPersistence } from './database/persistence';

const root = ReactDOM.createRoot(document.getElementById('root')!);
root.render(<p style={{ padding: '24px' }}>Opening your records…</p>);
db.initialize(createPersistence(), localStorage).then(() => {
  root.render(<React.StrictMode><App /></React.StrictMode>);
}).catch(error => {
  root.render(<div role="alert" style={{ padding: '24px' }}>
    <h2>Could not open your records</h2>
    <p>{error instanceof Error ? error.message : 'Database initialization failed.'}</p>
    <p>Your existing data has not been reset. Close and reopen the app to retry.</p>
  </div>);
});
