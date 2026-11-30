/** MyChannelsSection：普通用户私有渠道新增/删除（/me/models，fakeApi 驱动）。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';
import { MyChannelsSection } from './MyChannelsSection';

describe('MyChannelsSection', () => {
  beforeEach(() => { setApi(createFakeApi()); });

  it('空态 → 新增私有渠道后出现且标记已设置密钥', async () => {
    render(<MyChannelsSection />);
    await screen.findByTestId('my-channel-new');
    expect(screen.getByText(/还没有私有渠道/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-channel-new'));
    fireEvent.change(screen.getByTestId('my-channel-ref'), { target: { value: 'my-glm' } });
    fireEvent.change(screen.getByTestId('my-channel-model'), { target: { value: 'glm-4.6' } });
    fireEvent.change(screen.getByTestId('my-channel-base'), { target: { value: 'https://open.bigmodel.cn/api/paas/v4' } });
    fireEvent.change(screen.getByTestId('my-channel-key'), { target: { value: 'sk-secret' } });
    fireEvent.click(screen.getByTestId('my-channel-save'));

    const row = await screen.findByTestId('my-channel-row-my-glm');
    expect(row.textContent).toContain('my-glm');
    expect(row.textContent).toContain('密钥已设置');
  });

  it('两段式删除私有渠道', async () => {
    render(<MyChannelsSection />);
    await screen.findByTestId('my-channel-new');
    fireEvent.click(screen.getByTestId('my-channel-new'));
    fireEvent.change(screen.getByTestId('my-channel-ref'), { target: { value: 'tmp' } });
    fireEvent.change(screen.getByTestId('my-channel-model'), { target: { value: 'm' } });
    fireEvent.change(screen.getByTestId('my-channel-base'), { target: { value: 'http://x/v1' } });
    fireEvent.change(screen.getByTestId('my-channel-key'), { target: { value: 'k' } });
    fireEvent.click(screen.getByTestId('my-channel-save'));
    await screen.findByTestId('my-channel-row-tmp');
    fireEvent.click(screen.getByTestId('my-channel-delete-tmp'));
    fireEvent.click(screen.getByTestId('my-channel-delete-tmp'));
    await waitFor(() => expect(screen.queryByTestId('my-channel-row-tmp')).toBeNull());
  });
});
