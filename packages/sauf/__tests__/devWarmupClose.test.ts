import { describe, expect, it, vi } from 'vitest';
import LaratypeDevCommand from '../src/commands/dev';
import { DevRestarter } from '../src/utils/restarter';

/** #472 follow-up: the warmup server failing to close after the dev server is ready must not leave the app running. */
describe('sauf dev start: the warmup server fails to close', () => {
  it('tears down the started app and closes the dev server, then aborts with the close error', async () => {
    const order: string[] = [];
    const down = vi.fn(() => { order.push('app down'); });
    const command = new LaratypeDevCommand();
    command.opts = () => ({ port: '0', host: 'localhost' });
    const runner = {
      ready: async () => {},
      close: async () => { order.push('dev server closed'); },
      listen: async () => {},
      ssrLoadModule: async () => ({}),
    };
    const transpiler = {
      peekRunner: () => ({ close: async () => { throw new Error('warmup close failed'); } }),
      getConfig: () => ({}),
      setConfig: () => {},
      // The dev server's configureServer boots the app while `init()` runs
      init: async () => {
        const restarter = new DevRestarter(async () => ({ down }), () => {});
        await restarter.start();
        (command as unknown as { server: unknown }).server = restarter;
        return runner;
      },
    };

    await expect(command.boot(transpiler as never)).rejects.toThrow('warmup close failed');
    expect(down).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['dev server closed', 'app down']);
  });
});
