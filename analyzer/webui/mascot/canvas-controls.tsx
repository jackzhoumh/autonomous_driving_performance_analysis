import {InputNumber, Segmented, Switch, Typography} from 'antd';
import {t} from '../../../base/i18n/i18n';
import {
  canvasLimits, canvasPixels, chooseCanvasPreset, editCanvas, limitedAspect, MAX_SIZE, MIN_SIZE,
  scaleCanvas, setCanvasLock, type CanvasPreset, type CanvasSettings, type CanvasSize,
} from '../../../components/mascot/canvas-size';

function ratioLabel(size: CanvasSize) {
  let a = size.width, b = size.height;
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return (a / b).toFixed(3) + '∶1';
  while (b) [a, b] = [b, a % b];
  return `${size.width / a}∶${size.height / a}`;
}

interface CanvasProps {
  value: CanvasSettings;
  status: 'ready' | 'loading' | 'fallback';
  onChange(value: CanvasSettings): void;
}

export function CanvasControls({value, status, onChange}: CanvasProps) {
  const size = canvasPixels(value);
  const {min, max} = canvasLimits(value);
  const loading = status === 'loading';
  const {native} = value;
  const ratio = value.locked && native && value.aspect === native.width / native.height
    ? native : value.locked ? value.base : size;

  function dimension(axis: keyof CanvasSize, fieldId: string, label: string) {
    return (
      <label className="mascot-control" data-help={'mascot-' + axis}>
        <span>{label}</span>
        <InputNumber
          id={fieldId} aria-label={label} disabled={loading} precision={0} step={10}
          style={{width: '100%'}}
          min={editCanvas(value, axis, MIN_SIZE[axis]).base[axis]}
          max={editCanvas(value, axis, MAX_SIZE[axis]).base[axis]}
          value={size[axis]}
          onChange={v => { if (typeof v === 'number' && v !== size[axis]) onChange(editCanvas(value, axis, v)); }}
        />
      </label>
    );
  }

  return (
    <div className="mascot-size-controls" aria-busy={loading}>
      <div className="mascot-grid">
        <div className="mascot-control" data-help="mascot-size">
          <span>{t('尺寸预设')}</span>
          <Segmented<CanvasPreset>
            block size="small" aria-label={t('尺寸预设')} disabled={loading} value={value.preset}
            options={[
              {label: t('小'), value: 'small'},
              {label: t('中'), value: 'medium'},
              {label: t('大'), value: 'large'},
              {label: t('自定义'), value: 'custom'},
            ]}
            onChange={preset => onChange(chooseCanvasPreset(value, preset))}
          />
        </div>
        {dimension('width', 'mascotWidth', t('画布宽度（px）'))}
        {dimension('height', 'mascotHeight', t('画布高度（px）'))}
        <div className="mascot-control" data-help="mascot-aspect">
          <label htmlFor="mascotAspectLock">{t('锁定宽高比')}</label>
          <div className="mascot-field-row">
            <Switch id="mascotAspectLock" size="small" aria-label={t('锁定宽高比')} disabled={loading}
              checked={value.locked} onChange={locked => onChange(setCanvasLock(value, locked))}/>
            <span>{t('当前比例 {0}', ratioLabel(ratio))}</span>
          </div>
        </div>
        <label className="mascot-control" data-help="mascot-canvas-scale">
          <span>{t('画布缩放倍率')}</span>
          <InputNumber
            id="mascotCanvasScale" aria-label={t('画布缩放倍率')} suffix="×" disabled={loading}
            style={{width: '100%'}}
            min={min / 10} max={max / 10} step={0.1} precision={1} value={value.tenths / 10}
            onChange={v => { if (typeof v === 'number') onChange(scaleCanvas(value, v * 10)); }}
          />
        </label>
        <Typography.Text type="secondary" role="status">
          {t('基准尺寸 {0} × {1} px', value.base.width, value.base.height)}
          <br />
          {t('可调范围 {0}× 至 {1}×', (min / 10).toFixed(1), (max / 10).toFixed(1))}
        </Typography.Text>
      </div>
      {loading && <Typography.Text role="status">{t('正在读取模型画布尺寸…')}</Typography.Text>}
      {status === 'fallback' && <Typography.Text type="warning" role="status">
        {t('无法读取模型原始比例，预设使用默认尺寸，自定义尺寸保留。')}
      </Typography.Text>}
      {value.preset !== 'custom' && limitedAspect(native) && <Typography.Text type="warning" role="status">
        {t('模型比例超出画布尺寸范围，已使用最接近的可用比例。')}
      </Typography.Text>}
    </div>
  );
}
