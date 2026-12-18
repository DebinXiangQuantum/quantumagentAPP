/** 空白工作台的示例入口。只加载左侧程序，绝不在选择时启动任务。 */
import { QCL_SAMPLES } from '../../samples';

const shortcuts = [
  ['organic_acenes.py', '芳香族前线轨道', '苯、萘、蒽', '3 个分子'],
  ['organic_thiophene_oligomers.py', '噻吩链长与能隙', '单体至四聚体', '4 种链长'],
  ['organic_biphenyl_scan.py', '联苯扭转扫描', '0° 至 180°', '5 个角度'],
  ['n2_curve.py', '氮气键长扫描', '交互曲线与 PNG', '8 个距离'],
];

/** 点击后使用示例选择器同一份文件，所有坐标和计算步骤都能在编辑器中查看。 */
export function QuickStart({ load }: { load: (code: string) => void }) {
  return (
    <div className="studio-starters">
      <p>载入示例后，点击「运行代码」查看结果</p>
      <div>
        {shortcuts.map(([file, name, description, count]) => {
          const example = QCL_SAMPLES.find((item) => item.fileName === file);
          return (
            example && (
              <button key={file} type="button" onClick={() => load(example.content)}>
                <strong>{name}</strong>
                <span>
                  {description} · {count}
                </span>
              </button>
            )
          );
        })}
      </div>
    </div>
  );
}
