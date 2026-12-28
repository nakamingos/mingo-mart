import { ConsoleLogger, Injectable } from '@nestjs/common';
import { BehaviorSubject, filter, scan, tap } from 'rxjs';

export interface LogItem {
  message: string;
  optionalParams: string[];
  timestamp: string;
  type: LogType;
}

export type LogType = 'log' | 'debug' | 'error' | 'warn';

@Injectable()
export class CustomLogger extends ConsoleLogger {

  private singleLog = new BehaviorSubject<LogItem | null>(null);
  singleLog$ = this.singleLog.asObservable();

  private logCollection = new BehaviorSubject<LogItem[] | null>(null);
  logCollection$ = this.logCollection.asObservable();

  constructor() {
    super();

    this.singleLog$.pipe(
      filter(log => log !== null),
      scan((acc: LogItem[], log: LogItem) => [...acc, log].slice(-100), []),
      tap(logs => this.logCollection.next(logs)),
    ).subscribe();
  }

  // Both socket streams and reconnect history originate here. Only publish
  // recognized activity. Diagnostic text and logger context stay on the host.
  private publish(message: unknown, type: 'log' | 'debug'): void {
    if (typeof message !== 'string') return;
    let activity: string;
    switch (message) {
      case 'Queue Cleared':
      case 'Starting Backfill':
      case 'Starting Block Watcher':
      case 'Processing new ethscription':
      case 'Added ethscription':
        activity = message;
        break;
      default: {
        const block = /^Processing block ([0-9]{1,12}) \(L1\)$/.exec(message);
        if (block) {
          activity = `Processing block ${block[1]} (L1)`;
        } else if (/^Updated ethscription owner to 0x[0-9a-fA-F]{40} \((Transfer|Contract) event\)$/.test(message)) {
          activity = 'Updated ethscription owner';
        } else {
          return;
        }
      }
    }
    this.singleLog.next({
      message: activity, optionalParams: [], timestamp: new Date().toISOString(), type,
    });
  }

  override log(message: any, ...optionalParams: any[]): void {
    this.publish(message, 'log');
    super.log(message, ...optionalParams);
  }

  override debug(message: any, ...optionalParams: any[]): void {
    this.publish(message, 'debug');
    super.debug(message, ...optionalParams);
  }

  getLogs(): LogItem[] {
    return this.logCollection.getValue() || [];
  }
}
