import { formatManila } from '../core';

/** 'HH:MM' in Manila time (the business runs on Manila time whatever the device zone is). */
export const clockTime = (iso: string): string => formatManila(iso, 'minute').slice(11);

/** 'YYYY-MM-DD HH:MM:SS' in Manila time. */
export const dateTimeSeconds = (iso: string): string => formatManila(iso, 'second');
