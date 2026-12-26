import {translate} from '../../../base/i18n/i18n';
import {defaultInspection, parameterNames, ruleNames, type Parameter, type Rule} from '../../../components/analysis/obstacles/model';
import {folderImportHelp, zipImportHelp} from '../mascot/import-help';

export type HelpRow = [actions:string, zhTitle:string, enTitle:string, zh:string, en:string];
const inspections:Record<Parameter,[string,string]>={
  roiLength:['随车身航向移动的矩形检测范围的纵向长度。','Longitudinal extent of the inspection rectangle moving with the vehicle.'],
  roiWidth:['检测框沿车体横向的全宽。目标轮廓触及边界时纳入检查。','Full lateral width of the region. An object touching its boundary is included.'],
  egoLength:['用于构造自车轮廓并计算车身边缘净距的长度。','Vehicle length used for the ego outline and edge-to-edge distance.'],
  egoWidth:['用于构造自车轮廓并计算车身边缘净距的宽度。','Vehicle width used for the ego outline and edge-to-edge distance.'],
  egoOffsetX:['沿车体纵向从定位点移动到车身中心，参与轮廓和检测框定位。','Longitudinal displacement from the localization point to the vehicle center for the outline and region.'],
  egoOffsetY:['沿车体横向从定位点移动到车身中心。','Lateral displacement from the localization point to the vehicle center.'],
  maxFrameGap:['两次感知采样的时间间隔超过此值即打断连续帧检查。','A perception sampling gap above this limit breaks frame continuity.'],
  maxPoseGap:['仅在定位样本间隔允许时插值位置与航向。','Limit the interval across which position and heading may be interpolated.'],
  segmentGap:['同组分包之间允许接续的最大时间间隔。重叠或超出间隔时断开。','Largest allowed gap between consecutive shards in one group. Overlap or a larger gap breaks continuity.'],
  positionSpeed:['当前速度达到此值时使用运动目标的位移跳动阈值。','At or above this speed, apply the moving-object displacement threshold.'],
  movingJump:['运动目标相邻帧 XY 位移严格超过此值时记为跳动。','A moving object’s XY displacement must exceed this limit to count as a jump.'],
  staticJump:['低速目标相邻帧位移严格超过此值时记为跳动。','A low-speed object’s displacement must exceed this limit to count as a jump.'],
  headingJump:['按最短角差取绝对值，达到阈值时记录航向跳动。','Record a heading jump when the absolute shortest-angle difference reaches the threshold.'],
  shortFrames:['结合出现前和消失后的有效帧，判定短暂出现的最长持续帧数。','Maximum duration of a short appearance, checked with evidence before and after it.'],
  missingFrames:['至少连续缺失多少个有效帧才确认消失事件。','Number of consecutive valid missing frames required to confirm disappearance.'],
  lateFrames:['首帧近车且连续在检测框内达到该帧数时确认晚出现候选。','Required in-region sightings to confirm a near-vehicle late appearance.'],
  nearDistance:['以车身边缘到目标轮廓的净距判断是否近车。','Use edge-to-edge distance between vehicle and object to determine proximity.'],
  pairDistance:['两个不同 ID 的轮廓距离小于或等于此值时检查动静冲突。','Check moving/stationary conflict for different IDs whose outline distance is at most this limit.'],
  pairSpeed:['对邻近目标按速度分档，检查一动一静组合。','Speed boundary used to classify nearby objects as moving or stationary.'],
  predictionSpeed:['以目标速度确定预期有线或无线的运动／静止档。','Speed boundary for expected moving/stationary prediction behavior.'],
  linePoints:['同一候选轨迹中构成有效线所需的连续有限 XY 点数。','Required number of consecutive finite XY points in one candidate trajectory.'],
  lineLength:['有效预测线的累计长度必须超过此值。','Accumulated prediction path length must exceed this limit.'],
};
const rules:Record<Rule,[string,string]>={
  position:['比较同一目标相邻在框帧的 XY 位移，按当前速度分档。','Compare XY displacement of the same in-region object in consecutive frames using its speed class.'],
  heading:['比较相邻帧的最短角差并保留有符号变化。','Compare consecutive headings using their shortest difference and retain the signed change.'],
  disappearance:['核对首次缺失时刻、上次轮廓及消失确认帧，区分驶出和短暂出现。','Check the first missing instant, prior outline and confirmation frames to distinguish exits and brief sightings.'],
  late:['核对首次近车检出、之前缺失及后续连续检出证据。','Check the first near-ego detection, preceding absence and subsequent confirmed sightings.'],
  conflict:['在同帧不同 ID 的近邻间检查速度分类冲突。','Check close objects with different IDs for conflicting motion classes in the same frame.'],
  prediction:['核对采样时刻、目标 ID、预测线有效点与动静档。','Check sample time, object ID, valid prediction points and motion class.'],
  velocity:['检查框内目标的速度分量是否缺失或非有限。显式零速度有效。','Check in-region objects for missing or non-finite velocity components. Explicit zero is valid.'],
};
function inspectionRows():HelpRow[] {
  const rows:HelpRow[]=[];
  for (const key of Object.keys(inspections) as Parameter[]) {
    const name=parameterNames[key], [zh,en]=inspections[key];
    rows.push(['inspection.'+key,name,translate(name,'en'),zh+' 内置默认值 '+defaultInspection[key]+'。应用并重算后生效。',
      en+' Built-in default '+defaultInspection[key]+'. Apply and rerun to use it.']);
  }
  for (const key of Object.keys(rules) as Rule[]) rows.push(['inspection.'+key,ruleNames[key],translate(ruleNames[key],'en'),...rules[key]]);
  return rows;
}
export function controlReference(chapter:string):HelpRow[] {
  switch (chapter) {
    case 'obstacles':return inspectionRows();
    case 'mascot':return [
      ['mascot-preview','模型动态预览','Live model preview','展开详情先显示静态首帧。点击「开始预览」播放待机动画，可暂停和继续。预览按模型原始比例显示，不切换工作区角色或保存设置。','Details first shows a still image. Select Start preview to play the idle animation, then pause or resume it. The preview keeps the original aspect ratio without changing your workspace character or settings.'],
      ['mascot-preview-stop','停止预览','Stop preview','停止后恢复首帧截图，释放预览画布和纹理。工作区角色和轮播计时不受影响。','Stop to return to the first frame and release the preview canvas and textures. The workspace character and rotation timer are unaffected.'],
      ['mascot-preview-retry','重试首帧','Retry first frame','重新读取当前模型并生成静态首帧。也可直接开始动态预览。','Reload the model and capture its first frame again. You can also start the live preview directly.'],
      ['mascot-rotation mascotRotationEnabled','启用轮播','Enable rotation','默认关闭。开启看板娘并应用后，按每个角色的显示时长切换。设置与名单在本机保存，可随配置导出。','Off by default. Enable the mascot and apply settings to switch by duration. Save the list and settings locally or export them with your profile.'],
      ['mascot-rotation-mode','播放模式','Playback mode','顺序播放按名单循环。随机播放每轮打乱一次，所有角色各出现一次，跨轮避免连续重复。','Sequential mode follows the list. Shuffle plays each character once per round and avoids consecutive repeats between rounds.'],
      ['mascot-retry','重试轮播','Retry rotation','修复模型资源后，按已保存的名单重试。尚未应用的设置保持不变。','After fixing the model files, retry with the saved list. Pending edits are preserved.'],
      ['mascot-members','参与范围','Participating characters','全部角色会纳入新导入的模型。自定义名单仅播放已勾选的角色，按模型标识保存。','All characters includes new imports. A custom list uses only the checked characters and stores their model IDs.'],
      ['mascot-order','轮播顺序','Rotation order','拖动手柄或用上移、下移按钮排序。调整后按自定义名单播放，应用并保存后生效。','Drag a handle or use the move buttons to reorder the custom list. Apply and save for the change to take effect.'],
      ['mascot-duration','单角色显示时长','Time per character','每个角色默认 1 小时，可设 1 分钟至 48 小时，精确到分钟。应用后生效。后台与关闭期间也计时，返回时最多切换一次。','Each character defaults to one hour. Set 1 minute to 48 hours in whole minutes, then apply. Time continues in the background or while closed. At most one switch occurs on return.'],
      ['mascotEnabledSwitch','启用网页看板娘','Enable the mascot','应用后在分析工作区创建角色画布，关闭时释放显示资源。','Create the character canvas when applied. Disabling releases display resources.'],
      ['mascotImportZipBtn','导入 ZIP 压缩包','Import ZIP archive',...zipImportHelp],
      ['mascotImportFolderBtn','导入模型文件夹','Import model folder',...folderImportHelp],
      ['mascotReloadFolderBtn','重新加载','Reload','重新读取上次授权的文件夹。更新同一来源的资源，补回磁盘上仍存在的模型，保留磁盘已移除的缓存模型。','Scan the last authorized folder again. Refresh changed resources, restore models still on disk and keep cached models missing from disk.'],
      ['mascotAuthorizeFolderBtn','重新授权','Restore access','向浏览器申请上次文件夹的只读权限，获准后立即重新加载。拒绝时继续使用缓存。','Request read-only access to the last folder and rescan if granted. Cached models remain available if access is denied.'],
      ['mascotForgetFolderBtn','忘记文件夹','Forget folder','立即移除本机保存的目录授权记录，停止自动加载。已导入的模型和磁盘文件保持不变。','Remove the saved folder from this browser and stop automatic scans. Keep imported models and files on disk.'],
      ['mascot-size','尺寸预设','Size preset','小、中、大分别按模型原始比例适配 180 × 225、240 × 300、320 × 400 px 的范围，必要时等比放大到最小宽高。选择自定义以当前画布为 1.0×。每个角色独立保存。','Fit the original model ratio into a 180 × 225, 240 × 300 or 320 × 400 px box, expanding uniformly if needed to meet the minimum dimensions. Custom uses the current canvas as 1.0×. Settings are saved per character.'],
      ['mascot-width mascot-height mascotWidth mascotHeight','画布宽高','Canvas dimensions','宽度 120～640 px，高度 140～800 px。修改任一边会切换到自定义模式，并把新尺寸设为 1.0×。锁定时两边联动。','Width is 120–640 px and height is 140–800 px. Editing either dimension sets a custom 1.0× base. Locked dimensions change together.'],
      ['mascot-aspect mascotAspectLock','锁定宽高比','Lock aspect ratio','默认按模型原始画布比例联动宽高。关闭后可分别修改，再次开启时锁定当前比例。重新选择预设可恢复模型比例。','Link width and height using the original model canvas ratio by default. Unlock to edit independently and lock again to keep the current ratio. Choose a preset to restore the model ratio.'],
      ['mascot-canvas-scale mascotCanvasScale','画布缩放倍率','Canvas scale','按 0.1× 步进同时调整宽高，解锁后仍可使用。可调范围由两边的尺寸限制共同决定。应用并保存后生效，不改变模型缩放倍率。','Resize both dimensions in 0.1× steps even when unlocked. The allowed range respects both size limits. Apply and save to resize the canvas. Model scale stays unchanged.'],
      ['mascot-scale','模型缩放倍率','Model scale','在既定画布中成比例放大或缩小角色。','Scale the character uniformly within the configured canvas.'],
      ['mascot-offsetX mascot-offsetY','画布内偏移','Canvas offsets','调整模型在画布内的水平或垂直位置。','Shift the character horizontally or vertically within the canvas.'],
      ['mascot-opacity','不透明度','Opacity','调整角色画布的可见程度，百分比越大越不透明。','Adjust canvas visibility. A higher percentage is more opaque.'],
      ['mascot-maxFps mascot-maxDpr','渲染限制','Rendering limits','分别限制每秒渲染帧数和渲染像素比。降低值可减少角色绘制工作量。','Cap frames per second and rendering pixel ratio. Lower values reduce drawing work.'],
      ['mascotDraggableSwitch mascotResetPosition','拖动与复位','Drag and reset position','启用拖动后可移动画布。复位将位置草稿恢复为默认位置。','Enable dragging to move the canvas. Reset restores the default position in the draft.'],
      ['mascotPointerSwitch mascotTapSwitch','指针与点击交互','Pointer and tap interaction','分别控制模型跟随指针和响应点击动作。应用后在角色区域检验。','Control pointer tracking and tap reactions independently. Apply and try them on the character.'],
      ['mascotBreathSwitch mascotBlinkSwitch mascot-breathScale mascot-blinkIntervalSec','呼吸和眨眼','Breathing and blinking','选择启用的动画，调整呼吸幅度及平均眨眼间隔（秒）。','Enable individual animations, adjust breathing amplitude and the average blink interval in seconds.'],
      ['mascotPreferIdleSwitch mascotFallbackBreathSwitch mascot-motion','待机与表情','Idle motion and expression','选择导入模型的待机动作组或表情。可优先使用模型待机动画并配置缺失时的呼吸与眨眼。','Choose the imported model’s idle motion group or expression. Prefer its own idle motion and configure breathing/blinking fallback.'],
    ];
    case 'conversion':return [
      ['conversion-input','转换输入选择','Select conversion inputs','勾选该文件参与本次转换。相对时间零点和可选话题取自已勾选的输入。','Include this file in the conversion. Relative time and available topics use checked inputs.'],
      ['conversion-topic','导出话题选择','Select an output topic','勾选后仅将符合时间范围的该话题消息写入结果。','Include messages on this topic that fall within the selected interval.'],
    ];
    case 'solver':return [
      ['model-initial','模型初始状态','Model initial state','按登记模型通道所示单位填写初始值，重新计算时使用该组输入。','Enter the initial value in this model channel’s unit. The next solve uses these inputs.'],
      ['model-parameters','模型参数 JSON','Model parameter JSON','按登记模型结构编辑参数，重新计算后查看本次结果和验证信息。','Edit parameters using the registered model’s structure, then recompute and inspect the result and validation.'],
    ];
    default:return [];
  }
}
