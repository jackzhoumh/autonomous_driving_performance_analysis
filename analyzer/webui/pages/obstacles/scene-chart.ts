import {t} from '../../../../base/i18n/i18n';
import type {HeadingDirection} from '../../../../components/contracts/types';
import {egoPoint, finite, pointFromEgo, validPoint} from '../../../../components/analysis/obstacles/geometry';
import type {Ego, InspectionEvent, Scene, Target, XY} from '../../../../components/analysis/obstacles/model';
import {beijingTime} from '../../../../components/analysis/obstacles/model';
import {Chart, renderLegend, type Curve} from '../../../../ui/chart';
import {$, buttonById} from '../../../../ui/ui';

function viewportPoints(ego: Ego, local: boolean, direction?: HeadingDirection) {
  const [minX, maxX]: [number, number] =
    direction === 'forward' ? [-20, 80] : direction === 'reverse' ? [-80, 20] : [-50, 50];
  const corners: XY[] = [[minX, -20], [minX, 20], [maxX, -20], [maxX, 20]];
  return corners.map((point) => {
    const [x, y] = local ? point : pointFromEgo(point, ego);
    return {x, y};
  });
}

function travelArrow(ego: Ego, direction: HeadingDirection): XY[] {
  const frontLeft = ego.poly[0]!, frontRight = ego.poly[1]!, rearLeft = ego.poly[3]!;
  const length = Math.hypot(frontLeft[0] - rearLeft[0], frontLeft[1] - rearLeft[1]);
  const width = Math.hypot(frontLeft[0] - frontRight[0], frontLeft[1] - frontRight[1]);
  const tip = (direction === 'forward' ? 1 : -1) * length / 4;
  const arrow: XY[] = [[-tip, 0], [tip, 0], [tip / 2, width / 4], [NaN, NaN], [tip, 0], [tip / 2, -width / 4]];
  return arrow.map((point) => pointFromEgo(point, ego));
}

export class SceneChart {
  private readonly fitObstacles = buttonById('obstacleFitBounds');
  private readonly chart = new Chart(
    $('obstacleChart') as unknown as SVGSVGElement,
    $('obstacleHover'),
    760,
    1100,
    {orientation: 'x-up-y-left', heightFromContainer: true, headingAction: this.fitObstacles},
  );
  private obstaclePoints: Curve['points'] = [];
  private evidencePoints: {x: number; y: number}[] = [];
  constructor() {
    this.fitObstacles.onclick = () => this.chart.expandToPoints(this.obstaclePoints);
  }
  focusEvidence() {
    this.chart.focusPoints(this.evidencePoints);
  }
  private focus?: {x: number; y: number}[];
  draw(
    scene: Scene | undefined,
    frame: 'ego' | 'map',
    ordinal: number | undefined,
    event: InspectionEvent | undefined,
    reset: boolean,
    focus: boolean,
  ) {
    const groups = new Map<string, Curve>();
    const objects=new Map<Curve['points'][number], {target?:Target; xy:XY; line?:number}>();
    const local = frame === 'ego' && scene?.ego;
    const project = (p: XY) => (local ? egoPoint(p, local) : p);
    const add = (
      key: string,
      label: string,
      color: string,
      poly: XY[],
      source: string,
      polygon = false,
      dash?: string,
      note?: string,
      target?: Target,
      line?: number,
    ) => {
      if (!poly.length) return;
      const curve: Curve = groups.get(key) ?? {
        id: key, signal:'obstacle.'+key,
        label: t(label),
        color: 'var(' + color + ')',
        provenance: source,
        mark: polygon ? 'polygon' : 'path',
        dash,
        points: [],
      };
      if (curve.provenance && !curve.provenance.split(' ··· ').includes(source))
        curve.provenance += ' ··· ' + source;
      if (curve.points.length) curve.points.push({x: NaN, y: NaN});
      for (const [index,p] of poly.entries()) {
        const [x, y] = project(p);
        const sample={x,y,source,note,index,rowId:key+'/'+(target?.ordinal ?? '')+'/'+(line ?? '')};
        objects.set(sample,{target,xy:p,line});
        curve.points.push(sample);
      }
      groups.set(key, curve);
    };
    this.focus = undefined;
    if (scene) {
      const topic =
        scene.frame.file +
        ' #' +
        scene.frame.index +
        ' · ' +
        scene.frame.topic +
        '.perception_obstacle[]';
      const poses = (scene.poseSources ?? [])
        .map((ref) => ref.file + ' #' + ref.index + ' · ' + ref.topic + '.pose.position / heading')
        .join(' → ');
      if (scene.ego) {
        add(
          'region',
          '检测范围',
          '--series-state',
          [...scene.ego.roi.poly, scene.ego.roi.poly[0]!],
          t('定位插值与检测框尺寸') + ' · ' + poses,
          false,
          '5 4',
        );
        add(
          'ego',
          '自车车身',
          '--series-planning',
          scene.ego.poly,
          t('定位插值与车型尺寸') + ' · ' + poses,
          true,
        );
      }
      for (const o of scene.objects) {
        const selected =
          o.ordinal === ordinal ||
          (!!event &&
            (event.ordinal !== undefined
              ? scene.frame.id === event.frame.id && o.ordinal === event.ordinal
              : event.ids.includes(o.id!)));
        const tag = 'ID ' + (o.id ?? '—') + ' · #' + (o.ordinal + 1);
        if (o.shape) {
          add(
            selected ? 'selected' : 'observed',
            selected ? '选中目标' : '感知轮廓',
            selected ? '--heading-integrated-body' : '--series-measured',
            o.shape.poly,
            topic +
              (o.source === '原始多边形' ? '.polygon_point[]' : '.position / theta / length / width'),
            true,
            undefined,
            tag, o,
          );
          if (o.ordinal === ordinal)
            this.focus = o.shape.poly.map((p) => {
              const [x, y] = project(p);
              return {x, y};
            });
        }
        if (finite(o.x) && finite(o.y) && finite(o.vx) && finite(o.vy) && o.speed) {
          const x = o.x + o.vx,
            y = o.y + o.vy,
            angle = Math.atan2(o.vy, o.vx),
            head = Math.min(0.75, o.speed * 0.32);
          const arrow: XY[] = [
            [o.x, o.y],
            [x, y],
            [x - head * Math.cos(angle - 0.45), y - head * Math.sin(angle - 0.45)],
            [NaN, NaN],
            [x, y],
            [x - head * Math.cos(angle + 0.45), y - head * Math.sin(angle + 0.45)],
          ];
          add(
            'velocity',
            '速度箭头（1 s）',
            '--metric-3',
            arrow,
            topic + '.velocity',
            false,
            undefined,
            tag, o,
          );
        }
        for (const [lineIndex,line] of (o.lines ?? []).entries())
          if (line.some(validPoint))
            add(
              'prediction',
              '候选预测线',
              '--series-prediction',
              line,
              scene.prediction!.file +
                ' #' +
                scene.prediction!.index +
                ' · ' +
                scene.prediction!.topic +
                '.prediction_obstacle[].trajectory[].trajectory_point[].path_point',
              false,
              '5 3',
              tag, o, lineIndex,
            );
      }
      for (const overlay of scene.overlays)
        add(
          overlay.kind,
          overlay.label,
          overlay.kind === 'previous' ? '--metric-2' : '--series-reference',
          overlay.points,
          t('所选事件的实录证据帧') +
            ' · ' +
            (event?.evidence
              .map((e) => e.frame.file + ' #' + e.frame.index + ' ' + e.frame.topic)
              .join(' / ') ?? ''),
          false,
          overlay.kind === 'previous' ? '3 3' : undefined,
        );
      if (scene.ego && scene.travel) {
        const {direction, gear, source} = scene.travel;
        add(
          'travel',
          direction === 'forward' ? '行进方向（底盘档位） · 前进' : '行进方向（底盘档位） · 倒车',
          '--ink',
          travelArrow(scene.ego, direction),
          source.file + ' #' + source.index + ' · ' + source.topic + '.gear_location = ' + gear +
            ' · ' + t('定位插值与车型尺寸') + ' · ' + poses,
        );
      }
    }
    this.evidencePoints = ['selected', 'previous', 'distance'].flatMap(
      (key) => groups.get(key)?.points ?? [],
    );
    const curves = [...groups.values()];
    this.obstaclePoints = ['observed', 'selected'].flatMap((key) => groups.get(key)?.points ?? []);
    this.fitObstacles.disabled = !scene?.ego || !this.obstaclePoints.some(({x, y}) => finite(x) && finite(y));
    this.chart.reading={context:scene,clock:'geometry',unit:'m'};
    for (const c of curves) c.details=(point,i,add)=>{
      const info=objects.get(point);
      if (!info || !scene) return;
      const o=info.target;
      add(t('感知帧'),scene.frame.seq ?? scene.frame.index);
      add(t('录包时间'),scene.frame.ns,'ns');
      add(t('来源文件'),scene.frame.file); add(t('话题'),scene.frame.topic);
      add('ID',o?.id); add(t('节点索引'),i);
      add(t('地图坐标'),info.xy.join(' / '),'m');
      if (scene.ego) add(t('自车坐标'),egoPoint(info.xy,scene.ego).join(' / '),'m');
      add('vₓ',o?.vx,'m/s'); add('vᵧ',o?.vy,'m/s'); add('v',o?.speed,'m/s'); add('θ',o?.theta,'rad');
      add(t('轮廓来源'),o?.source && t(o.source));
      if (info.line!==undefined) {
        add(t('预测线索引'),info.line);
        add(t('预测帧'),scene.prediction?.seq ?? scene.prediction?.index);
      }
    };
    this.chart.set(
      curves,
      local ? [t('自车 Y 向左 (m)'), t('自车 X 向前 (m)')] : [t('地图 Y (m)'), t('地图 X (m)')],
      true,
      reset,
      undefined,
      false,
      scene?.ego && viewportPoints(scene.ego, !!local, scene.travel?.direction),
    );
    if (focus && this.focus) this.chart.focusPoints(this.focus);
    renderLegend($('obstacleLegend'), curves);
  }
  async png(scene: Scene): Promise<Blob> {
    const svg = await this.chart.exportImage(
      scene.frame.file + ' · #' + scene.frame.index + ' · ' + beijingTime(scene.frame.ns),
    );
    const image = new Image(),
      url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml;charset=utf-8'}));
    try {
      image.src = url;
      await image.decode();
      const view = new DOMParser()
        .parseFromString(svg, 'image/svg+xml')
        .documentElement.getAttribute('viewBox')!
        .split(/\s+/)
        .map(Number);
      const canvas = document.createElement('canvas');
      canvas.width = view[2]!;
      canvas.height = view[3]!;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw Error('无法生成 PNG');
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(Error('无法生成 PNG'))), 'image/png'),
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}
