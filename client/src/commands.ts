/**
 * Command interface for the UI: abstract the client's command sending.
 *
 * The client uses this to emit WorldCommand objects without knowing how
 * they're transmitted. Tests inject a fake; the app plugs in the real handler.
 */

export interface WorldCommand {
  type: string;
  [key: string]: unknown;
}

export interface CommandSender {
  send(cmd: WorldCommand): Promise<void>;
}

export const defaultCommandSender: CommandSender = {
  async send(cmd: WorldCommand) {
    console.log('WorldCommand:', cmd);
  },
};
