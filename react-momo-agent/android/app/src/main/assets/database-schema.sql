CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE transactions (
    position INTEGER PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    amount_pesewas INTEGER NOT NULL CHECK(typeof(amount_pesewas) = 'integer' AND amount_pesewas > 0),
    status TEXT NOT NULL CHECK(status IN ('SUCCESSFUL', 'FAILED', 'CANCELLED', 'REVERSED')),
    payload TEXT NOT NULL
);
CREATE TABLE adjustments (position INTEGER PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE closings (position INTEGER PRIMARY KEY, closing_date TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
CREATE TABLE ledger (position INTEGER PRIMARY KEY, payload TEXT NOT NULL);
