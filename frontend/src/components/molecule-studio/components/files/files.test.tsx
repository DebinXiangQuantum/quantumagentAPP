/** 上传弹窗与下载菜单的键盘、帧选择和错误保护。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ImportDialog } from './ImportDialog';
import { ExportMenu } from './ExportMenu';

const xyz = '2\nnitrogen\nN 0 0 0\nN 0 0 1.1\n';
afterEach(cleanup);

describe('ImportDialog', () => {
  it('selects a frame and passes the parsed file to its parent', () => {
    const onImport = vi.fn();
    render(
      <ImportDialog onClose={vi.fn()} onImport={onImport} initial={{ fileName: 'scan.xyz', content: xyz + xyz }} />,
    );
    fireEvent.change(screen.getByLabelText('结构 / 帧'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: '导入到画板' }));
    expect(onImport).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'scan.xyz', structures: expect.any(Array) }),
      1,
    );
  });
  it('reports parse failure and prevents an accidental import', () => {
    render(<ImportDialog onClose={vi.fn()} onImport={vi.fn()} initial={{ fileName: 'bad.xyz', content: 'broken' }} />);
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.getByRole('button', { name: '导入到画板' })).toBeDisabled();
  });
  it('closes on Escape and contains Tab focus', () => {
    const onClose = vi.fn();
    render(<ImportDialog onClose={onClose} onImport={vi.fn()} />);
    const first = screen.getByRole('button', { name: '关闭导入窗口' });
    const last = screen.getByRole('button', { name: '取消' });
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('accepts dropped files and prevents importing a failed replacement', async () => {
    const onImport = vi.fn();
    const { container } = render(
      <ImportDialog onClose={vi.fn()} onImport={onImport} initial={{ fileName: 'n.xyz', content: xyz }} />,
    );
    fireEvent.drop(container.querySelector('.studio-file-drop')!, {
      dataTransfer: { files: [new File(['bad'], 'broken.xyz')] },
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法导入'));
    expect(screen.getByText('n.xyz')).toBeVisible();
    expect(screen.getByRole('button', { name: '导入到画板' })).toBeDisabled();
    expect(onImport).not.toHaveBeenCalled();
  });
});

describe('ExportMenu', () => {
  it('blocks invalid molecule downloads while permitting code', () => {
    render(<ExportMenu current={null} code={'print(1)'} />);
    fireEvent.click(screen.getByRole('button', { name: '下载分子' }));
    expect(screen.getByRole('menuitem', { name: '3D XYZ' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: '2D MOL' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: '3D SDF' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'QCL · .py' })).toBeEnabled();
  });
  it('honors the parent busy/invalid guard', () => {
    render(<ExportMenu current={null} code={'print(1)'} disabled />);
    expect(screen.getByRole('button', { name: '下载分子' })).toBeDisabled();
  });
  it('downloads QCL with a .py filename and closes the menu', () => {
    const makeUrl = vi.fn(() => 'blob:local-test');
    const revokeUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: makeUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('molecule.py');
    });
    render(<ExportMenu current={null} code={'print(1)'} />);
    fireEvent.click(screen.getByRole('button', { name: '下载分子' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'QCL · .py' }));
    expect(makeUrl).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下载分子' })).toHaveFocus();
    click.mockRestore();
  });
});
