/** 验证平台 StrictMode 下，每次真正进入画板只初始化一次第三方编辑器。 */
import { render, waitFor } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { expect, it, vi } from 'vitest';
import { KetcherBoard } from './KetcherBoard';

const disposed = vi.hoisted(() => vi.fn());
vi.mock('./KetcherEditor', () => ({
  default: function TestEditor({ onInit }: { onInit: (editor: object) => void }) {
    useEffect(() => {
      onInit({});
      return () => { disposed(); };
    }, [onInit]);
    return null;
  },
}));

it('首次打开和离开后重进，各自只初始化并卸载一个编辑器', async () => {
  const ready = vi.fn();
  const editor = <StrictMode><KetcherBoard onReady={ready} onError={vi.fn()} /></StrictMode>;
  const first = render(editor);
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
  expect(disposed).not.toHaveBeenCalled();
  first.unmount();
  await waitFor(() => expect(disposed).toHaveBeenCalledTimes(1));
  const second = render(editor);
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(2));
  second.unmount();
  await waitFor(() => expect(disposed).toHaveBeenCalledTimes(2));
});
