export interface ReplyTurn {
  readonly entertainment: boolean;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  finish(): void;
  /** 让发起切换的模型调用收到这次工具的结果。 */
  allowModeChange(): void;
  /** 本回合已成功发出语音：之后的文字/表情包不再补发。 */
  markVoiceSent(): void;
  /** 本回合是否已经发过语音。 */
  voiceSent(): boolean;
}

/** 切换会永久作废旧 turn；即使模式随后切回，旧 signal 也不会恢复。 */
export class ModeTurns {
  private readonly entertainment: (groupId: string) => boolean;
  private readonly active = new Set<{ groupId?: string; controller: AbortController; turn: ReplyTurn }>();
  private closed = false;

  constructor(entertainment: (groupId: string) => boolean) {
    this.entertainment = entertainment;
  }

  begin(groupId?: string): ReplyTurn {
    let voiceSent = false;
    let allowedModeChange = false;
    const controller = new AbortController();
    const entertainment = groupId !== undefined && this.entertainment(groupId);
    const turn: ReplyTurn = {
      entertainment,
      signal: controller.signal,
      isCurrent: () => !this.closed && !controller.signal.aborted
        && (allowedModeChange || groupId === undefined || entertainment === this.entertainment(groupId)),
      finish: () => { this.active.delete(entry); },
      allowModeChange: () => { allowedModeChange = true; },
      markVoiceSent: () => { voiceSent = true; },
      voiceSent: () => voiceSent,
    };
    const entry = { groupId, controller, turn };
    if (this.closed) controller.abort();
    else this.active.add(entry);
    return turn;
  }

  invalidate(groupId: string, except?: ReplyTurn): void {
    for (const entry of this.active) {
      if (entry.groupId !== groupId || entry.turn === except) continue;
      this.active.delete(entry);
      entry.controller.abort("群聊模式已切换");
    }
  }

  close(): void {
    this.closed = true;
    for (const entry of this.active) entry.controller.abort("桥接正在关闭");
    this.active.clear();
  }
}
