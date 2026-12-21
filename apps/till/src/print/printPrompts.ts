/**
 * Imperative prompt queue for printing (mirrors requireSupervisor): the printer service calls
 * `askPrinted` / `askResolve` / `preview` / `fault`; <PrintPromptHost/> renders them.
 */
import { useSyncExternalStore } from 'react';
import type { PrintDoc } from '../core';
import type { PrinterFault } from '../contracts';

export type ResolveChoice = 'reprint' | 'mark_done' | 'not_printed';

/** What the printer service needs from the UI. */
export interface PrintUi {
  /** "Did invoice N print?" true = yes it printed. */
  askPrinted(documentNo: string): Promise<boolean>;
  /**
   * Hub job is `uncertain`: choose Reprint / Mark as printed; null = decide later. A no-sale slip cannot be
   * reprinted, so it is offered "Mark as printed" or "It did not print" instead.
   */
  askResolve(documentNo: string, opts?: { noSale?: boolean }): Promise<ResolveChoice | null>;
  /** Show a printer fault banner; null clears it. */
  fault(text: string | null): void;
  /** Show a queued/unprinted document on screen. Resolves when dismissed. */
  preview(doc: PrintDoc, title: string, width: 42 | 48): Promise<void>;
}

export type PrintPrompt =
  | { id: number; kind: 'printed'; documentNo: string; resolve: (printed: boolean) => void }
  | {
      id: number;
      kind: 'resolve';
      documentNo: string;
      noSale: boolean;
      resolve: (c: ResolveChoice | null) => void;
    }
  | {
      id: number;
      kind: 'preview';
      title: string;
      doc: PrintDoc;
      width: 42 | 48;
      resolve: () => void;
    };

export interface PrintPrompts {
  readonly ui: PrintUi;
  current(): PrintPrompt | null;
  faultText(): string | null;
  subscribe(fn: () => void): () => void;
}

const FAULT_TEXT: Record<PrinterFault, string> = {
  offline: 'Printer is offline — check its power and cable',
  paper_out: 'Printer out of paper',
  cover_open: 'Printer cover is open',
  timeout: "Printer isn't responding",
  unknown: 'Printer problem — check the printer',
};

export const faultText = (f: PrinterFault | undefined): string => FAULT_TEXT[f ?? 'unknown'];

export function createPrintPrompts(): PrintPrompts {
  const queue: PrintPrompt[] = [];
  const listeners = new Set<() => void>();
  let head: PrintPrompt | null = null;
  let fault: string | null = null;
  let seq = 0;
  const emit = (): void => {
    head = queue[0] ?? null;
    for (const l of [...listeners]) l();
  };
  const finish = (p: PrintPrompt): void => {
    const i = queue.indexOf(p);
    if (i >= 0) queue.splice(i, 1);
    emit();
  };

  const ui: PrintUi = {
    askPrinted: (documentNo) =>
      new Promise((resolve) => {
        const p: PrintPrompt = {
          id: ++seq,
          kind: 'printed',
          documentNo,
          resolve: (v) => {
            finish(p);
            resolve(v);
          },
        };
        queue.push(p);
        emit();
      }),
    askResolve: (documentNo, opts) =>
      new Promise((resolve) => {
        const p: PrintPrompt = {
          id: ++seq,
          kind: 'resolve',
          documentNo,
          noSale: opts?.noSale === true,
          resolve: (v) => {
            finish(p);
            resolve(v);
          },
        };
        queue.push(p);
        emit();
      }),
    fault(text) {
      fault = text;
      emit();
    },
    preview: (doc, title, width) =>
      new Promise((resolve) => {
        const p: PrintPrompt = {
          id: ++seq,
          kind: 'preview',
          title,
          doc,
          width,
          resolve: () => {
            finish(p);
            resolve();
          },
        };
        queue.push(p);
        emit();
      }),
  };

  return {
    ui,
    current: () => head,
    faultText: () => fault,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

export const printPrompts: PrintPrompts = createPrintPrompts();

export function usePrintPrompt(p: PrintPrompts = printPrompts): PrintPrompt | null {
  return useSyncExternalStore(p.subscribe, p.current, p.current);
}

export function usePrintFault(p: PrintPrompts = printPrompts): string | null {
  return useSyncExternalStore(p.subscribe, p.faultText, p.faultText);
}
