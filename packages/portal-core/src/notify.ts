/**
 * Notification (portal-v0-spec.md §5).
 *
 * One interface, one v0 implementation that just logs — a real email
 * adapter (SMTP, a provider API) implements the same interface later;
 * nothing calling `NotificationService` changes.
 */

export interface OrderSubmittedNotice {
  readonly kind: 'order_submitted';
  readonly orderId: number;
  readonly clientName: string;
}

/**
 * A client asked for changes to a delivery (issue #177, portal-v0-spec.md §2c). The order and the
 * client's name, never what the client wrote: the comment is read in the portal.
 */
export interface OrderChangesRequestedNotice {
  readonly kind: 'changes_requested';
  readonly orderId: number;
  readonly clientName: string;
}

/** What the admin is told about. */
export type AdminNotice = OrderSubmittedNotice | OrderChangesRequestedNotice;

export interface OrderDeliveredNotice {
  readonly kind: 'order_delivered';
  readonly orderId: number;
  readonly clientEmail: string;
}

export type Notice = AdminNotice | OrderDeliveredNotice;

export interface NotificationService {
  /**
   * Whether a notice reaches its recipient by email. `false` for an implementation that only
   * records what it would have sent: a screen must not tell the admin a client was told
   * (issue #414). Required, so each implementation states it.
   */
  readonly sendsEmail: boolean;
  notifyAdmin(notice: AdminNotice): Promise<void> | void;
  notifyClient(notice: OrderDeliveredNotice): Promise<void> | void;
}

/** v0 placeholder: logs what would be sent instead of actually sending it. */
export class ConsoleNotificationService implements NotificationService {
  /** Nothing leaves the process: the notices go to the log. */
  readonly sendsEmail = false;

  notifyAdmin(notice: AdminNotice): void {
    const what = notice.kind === 'order_submitted' ? 'submitted' : 'changes requested';
    console.log(
      `[notify] order #${notice.orderId} ${what} by ${notice.clientName} — admin notified`,
    );
  }

  notifyClient(notice: OrderDeliveredNotice): void {
    console.log(
      `[notify] order #${notice.orderId} delivered — would email ${notice.clientEmail}`,
    );
  }
}
