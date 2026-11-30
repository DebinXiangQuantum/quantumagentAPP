import { render } from '@testing-library/react';
import { describe, it } from 'vitest';
import { CircuitCanvas } from './CircuitCanvas';

describe('angle probe', () => {
  it('prints gate labels for rotation ops', () => {
    const payload = {
      qubits: 3,
      operations: [
        { gate: 'RZ', targets: [0], theta: 2.6998061866787353 },
        { gate: 'RY', targets: [0], theta: 1.5707963267948963 },
        { gate: 'RX', targets: [1], theta: -1.0546642226553367 },
        { gate: 'CX', controls: [0], targets: [1] },
        { gate: 'MEASURE', targets: [0, 1, 2] },
      ],
    };
    const { container } = render(<CircuitCanvas payload={payload as never} />);
    const texts = Array.from(container.querySelectorAll('text')).map((t) => t.textContent);
    // eslint-disable-next-line no-console
    console.log('TEXT_LABELS=', JSON.stringify(texts));
  });
});
