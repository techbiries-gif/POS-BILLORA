/** Faults a printer transport can report (Task 11 adds sendRaw/queryStatus). */
export type PrinterFault = 'offline' | 'paper_out' | 'cover_open' | 'timeout' | 'unknown';
