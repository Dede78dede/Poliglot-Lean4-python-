import type {
  CommandRegistration,
  CommandCategory,
  CommandPayloadMap,
  Disposable,
  ContextSnapshot,
  ContextKey,
  ContextValue,
  KnownCommandId,
} from '../../types/navigation';
import { evaluateWhenClause } from '../when/when-clause';
import { contextKeyService, type ContextKeyService } from './context-key-service';

import { ExternalStoreBase } from '../../../shared/stores/external-store-base';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const logger = createLogger('command-registry');

export class CommandRegistry extends ExternalStoreBase<readonly CommandRegistration[]> {
  private commands = new Map<string, CommandRegistration>();

  constructor() {
    super({ id: 'commandRegistry', multiTabSync: true });
  }

  public registerCommand(command: CommandRegistration): Disposable {
    this.commands.set(command.id, command);
    this.notify();

    return {
      dispose: () => {
        if (this.commands.get(command.id) === command) {
          this.commands.delete(command.id);
          this.notify();
        }
      },
    };
  }

  public registerCommands(commandList: readonly CommandRegistration[]): Disposable {
    const disposables = commandList.map((c) => this.registerCommand(c));
    return {
      dispose: () => {
        for (const d of disposables) {
          d.dispose();
        }
      },
    };
  }

  public getCommand(id: string): CommandRegistration | undefined {
    return this.commands.get(id);
  }

  public getAllCommands(): readonly CommandRegistration[] {
    return this.getSnapshot();
  }

  public getCommandsForCategory(category: CommandCategory): readonly CommandRegistration[] {
    return this.getAllCommands().filter((c) => c.category === category);
  }

  public isCommandVisible(
    id: string,
    context:
      | ContextKeyService
      | ContextSnapshot
      | Partial<Record<ContextKey, ContextValue>>
      | Record<string, unknown> = contextKeyService
  ): boolean {
    const cmd = this.commands.get(id);
    if (!cmd) return false;
    if (!cmd.when) return true;
    return evaluateWhenClause(cmd.when, context);
  }

  public isCommandEnabled(
    id: string,
    context:
      | ContextKeyService
      | ContextSnapshot
      | Partial<Record<ContextKey, ContextValue>>
      | Record<string, unknown> = contextKeyService
  ): boolean {
    const cmd = this.commands.get(id);
    if (!cmd) return false;
    if (cmd.precondition && !evaluateWhenClause(cmd.precondition, context)) {
      return false;
    }
    return this.isCommandVisible(id, context);
  }

  public executeCommand<K extends KnownCommandId>(
    id: K,
    ...args: CommandPayloadMap[K]
  ): Promise<unknown>;
  public executeCommand(id: string, ...args: readonly unknown[]): Promise<unknown>;
  public async executeCommand(id: string, ...args: readonly unknown[]): Promise<unknown> {
    const cmd = this.commands.get(id);
    if (!cmd) {
      throw new Error(`Command not found: "${id}"`);
    }

    if (!this.isCommandEnabled(id)) {
      logger.warn('Command executed while disabled by condition', undefined, { commandId: id });
    }

    try {
      return await cmd.handler(...args);
    } catch (err: unknown) {
      logger.error('Error executing command', undefined, { commandId: id, error: getErrorMessage(err) });
      throw err;
    }
  }

  protected computeSnapshot(): readonly CommandRegistration[] {
    return Object.freeze(Array.from(this.commands.values()));
  }

  public reset(): void {
    this.commands.clear();
    this.notify();
  }
}

export const commandRegistry = new CommandRegistry();
