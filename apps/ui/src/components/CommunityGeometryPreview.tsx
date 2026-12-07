import { ContactShadows, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PerspectiveCamera, PMREMGenerator, Vector3, type Object3D } from 'three';
import { RoomEnvironment, type OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  TbArrowsMaximize,
  TbMaximize,
  TbMinimize,
  TbPlayerPause,
  TbPlayerPlay,
  TbZoomIn,
  TbZoomOut,
} from 'react-icons/tb';
import { useTheme } from '../contexts/ThemeContext';
import { Button, IconButton } from './ui';
import {
  FALLBACK_PREVIEW_SCENE_STYLE,
  type PreviewSceneStyle,
} from '../services/previewSceneConfig';
import { getCommunityPublicationSceneStyle } from '../services/communityImageStyle';
import { isLightTheme } from '../themes';
import {
  buildPreview3dObject,
  loadOffPreviewModelFromUrl,
  parseOffPreviewModel,
  type ParsedPreview3dModel,
} from '../services/preview3dModel';
import {
  COMMUNITY_VIEW_DIRECTIONS,
  communityFitDistance,
  orbitCommunityCamera,
  type CommunityCameraAction,
  type CommunityView,
} from './communityViewerMath';
import {
  useCommunityFullscreen,
  useCommunityMedia,
  useCommunityVisibility,
} from './communityViewerHooks';
import './CommunityViewer.css';
import { CommunityViewerMenu } from './CommunityViewerMenu';

interface CameraCommand {
  id: number;
  action: CommunityCameraAction;
}
const VIEW_LABELS: Record<CommunityView, string> = {
  front: '正视图',
  right: '右视图',
  top: '俯视图',
  isometric: '等轴视图',
};

function Scene({
  model,
  style,
  command,
  wireframe,
  modelColors,
  neutralColor,
  rotate,
  interactive,
  onInteract,
}: {
  model: ParsedPreview3dModel;
  style: PreviewSceneStyle;
  command: CameraCommand;
  wireframe: boolean;
  modelColors: boolean;
  neutralColor: string;
  rotate: boolean;
  interactive: boolean;
  onInteract: () => void;
}) {
  const { camera, size, invalidate, gl, scene } = useThree();
  useEffect(() => {
    const generator = new PMREMGenerator(gl);
    const room = RoomEnvironment();
    const target = generator.fromScene(room, 0.04);
    const previous = scene.environment;
    scene.environment = target.texture;
    invalidate();
    return () => {
      scene.environment = previous;
      target.dispose();
      generator.dispose();
      room.traverse((child: Object3D) => {
        const resource = child as Object3D & {
          geometry?: { dispose: () => void };
          material?: { dispose: () => void } | Array<{ dispose: () => void }>;
        };
        resource.geometry?.dispose();
        if (Array.isArray(resource.material)) resource.material.forEach((item) => item.dispose());
        else resource.material?.dispose();
      });
    };
  }, [gl, scene, invalidate]);
  const controls = useRef<OrbitControlsImpl>(null);
  const previous = useRef<{ model: ParsedPreview3dModel | null; commandId: number }>({
    model: null,
    commandId: -1,
  });
  const object = useMemo(
    () =>
      buildPreview3dObject({
        parsed: model,
        // The background changes with the theme; the model's materials and mesh stay identical.
        sceneStyle: modelColors
          ? FALLBACK_PREVIEW_SCENE_STYLE
          : { ...FALLBACK_PREVIEW_SCENE_STYLE, modelColor: neutralColor },
        useModelColors: modelColors,
        wireframe,
      }),
    [model, modelColors, neutralColor, wireframe]
  );
  useEffect(() => () => object.dispose(), [object]);
  useFrame(() => {
    if (rotate) invalidate();
  });
  useLayoutEffect(() => {
    const orbit = controls.current;
    if (!orbit || !(camera instanceof PerspectiveCamera)) return;
    const initial = previous.current.model !== model;
    const action = initial
      ? 'isometric'
      : previous.current.commandId === command.id
        ? 'fit'
        : command.action;
    previous.current = { model, commandId: command.id };
    const frame = model.frame;
    const fitDistance = communityFitDistance(
      frame,
      size.width / Math.max(1, size.height),
      camera.fov
    );
    const offset = camera.position.clone().sub(orbit.target);
    if (action === 'zoom-in' || action === 'zoom-out') {
      const distance = Math.min(
        fitDistance * 8,
        Math.max(frame.maxDim * 0.06, offset.length() * (action === 'zoom-in' ? 0.8 : 1.25))
      );
      camera.position.copy(orbit.target).add(offset.normalize().multiplyScalar(distance));
    } else if (
      action === 'left' ||
      action === 'rightward' ||
      action === 'up' ||
      action === 'down'
    ) {
      camera.up.set(0, 1, 0);
      camera.position.copy(orbit.target).add(orbitCommunityCamera(offset, action));
    } else {
      const direction =
        action === 'fit' ? offset.normalize() : new Vector3(...COMMUNITY_VIEW_DIRECTIONS[action]);
      if (direction.lengthSq() < 0.001) direction.set(1, 0.8, 1);
      if (action === 'top') camera.up.set(0, 0, -1);
      else if (action !== 'fit') camera.up.set(0, 1, 0);
      orbit.target.copy(frame.center);
      camera.position.copy(frame.center).addScaledVector(direction.normalize(), fitDistance);
    }
    camera.near = Math.max(frame.maxDim / 1000, 0.00001);
    camera.far = Math.max(fitDistance * 100, 10);
    orbit.minDistance = Math.max(frame.maxDim * 0.06, 0.0001);
    orbit.maxDistance = fitDistance * 8;
    camera.updateProjectionMatrix();
    orbit.update();
    invalidate();
  }, [camera, command, invalidate, model, size.height, size.width]);
  return (
    <>
      <color attach="background" args={[style.backgroundColor]} />
      <ambientLight color={style.ambientLight.color} intensity={style.ambientLight.intensity} />
      <directionalLight
        color={style.directionalLight.color}
        position={style.directionalLight.position}
        intensity={style.directionalLight.intensity}
      />
      <primitive object={object.root} dispose={null} />
      {!wireframe && (
        <ContactShadows
          key={object.root.uuid}
          position={[
            model.frame.center.x,
            model.frame.box.min.y - model.frame.maxDim * 0.005,
            model.frame.center.z,
          ]}
          opacity={style.contactShadows.opacity}
          scale={Math.max(model.frame.size.x, model.frame.size.z, 0.01) * 2.5}
          far={Math.max(model.frame.maxDim * 2, 0.1)}
          blur={style.contactShadows.blur}
          resolution={256}
          frames={1}
        />
      )}
      <OrbitControls
        ref={controls}
        makeDefault
        enabled={interactive}
        enableDamping
        autoRotate={rotate}
        autoRotateSpeed={0.7}
        onStart={onInteract}
      />
    </>
  );
}

/** A small standalone viewer: no editor toolbars, CAD workers, or source access. */
export default function CommunityGeometryPreview({
  content,
  onRetry,
  active = true,
  onFullscreen,
  fullscreenActive = false,
}: {
  content: string;
  onRetry?: () => void;
  active?: boolean;
  onFullscreen?: () => void;
  fullscreenActive?: boolean;
}) {
  const { theme } = useTheme();
  const style = getCommunityPublicationSceneStyle(isLightTheme(theme) ? 'light' : 'dark');
  const root = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const reducedMotion = useCommunityMedia('(prefers-reduced-motion: reduce)');
  const coarse = useCommunityMedia('(pointer: coarse)');
  const visible = useCommunityVisibility(root);
  const { fullscreen: nativeFullscreen, expanded, toggleFullscreen } = useCommunityFullscreen(root);
  const fullscreen = fullscreenActive || nativeFullscreen;
  const [model, setModel] = useState<ParsedPreview3dModel | null>(null);
  const [error, setError] = useState('');
  const [wireframe, setWireframe] = useState(false);
  const [modelColors, setModelColors] = useState(true);
  const [rotate, setRotate] = useState(false);
  const [touchActive, setTouchActive] = useState(false);
  const [command, setCommand] = useState<CameraCommand>({ id: 0, action: 'isometric' });
  const action = (next: CommunityCameraAction) => {
    setRotate(false);
    setCommand((current) => ({ id: current.id + 1, action: next }));
  };
  useEffect(() => {
    if (reducedMotion) setRotate(false);
  }, [reducedMotion]);
  useEffect(() => {
    if (coarse) setTouchActive(fullscreen);
  }, [coarse, fullscreen]);
  useEffect(() => {
    const controller = new AbortController();
    let owned: ParsedPreview3dModel | null = null;
    setError('');
    setModel(null);
    setRotate(false);
    const accept = (parsed: ParsedPreview3dModel) => {
      if (controller.signal.aborted) {
        parsed.dispose();
        return;
      }
      if (!parsed.groups.length) {
        parsed.dispose();
        setError('模型没有可显示的几何体。');
        return;
      }
      owned = parsed;
      setModel(parsed);
    };
    let url: string | undefined;
    if (typeof Worker === 'undefined') {
      try {
        accept(
          parseOffPreviewModel({
            content,
            fallbackColor: FALLBACK_PREVIEW_SCENE_STYLE.modelColor,
            version: 'community',
            buildBvh: false,
          })
        );
      } catch {
        setError('无法读取模型网格，请重试预览。');
      }
    } else {
      url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
      void loadOffPreviewModelFromUrl({
        url,
        fallbackColor: FALLBACK_PREVIEW_SCENE_STYLE.modelColor,
        version: 'community',
        signal: controller.signal,
      })
        .then(accept)
        .catch(() => {
          if (!controller.signal.aborted) setError('无法读取模型网格，请重试预览。');
        });
    }
    return () => {
      controller.abort();
      owned?.dispose();
      if (url) URL.revokeObjectURL(url);
    };
  }, [content]);

  return (
    <div
      ref={root}
      className={`community-viewer${expanded ? ' is-expanded' : ''}`}
      role="region"
      tabIndex={0}
      aria-label="可交互的社区三维模型预览"
      aria-describedby={hintId}
      data-testid="community-3d-preview"
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey)
          return;
        const keys: Record<string, CommunityCameraAction> = {
          ArrowLeft: 'left',
          ArrowRight: 'rightward',
          ArrowUp: 'up',
          ArrowDown: 'down',
          '+': 'zoom-in',
          '=': 'zoom-in',
          '-': 'zoom-out',
          '0': 'fit',
          '1': 'front',
          '2': 'right',
          '3': 'top',
          '4': 'isometric',
        };
        if (keys[event.key]) {
          event.preventDefault();
          action(keys[event.key]);
        }
        if (event.key === 'Escape') setTouchActive(false);
      }}
    >
      <div className="community-viewer__surface">
        {error ? (
          <div className="community-viewer__status">
            <p role="alert">{error}</p>
            {onRetry && (
              <Button size="sm" onClick={onRetry}>
                重试预览
              </Button>
            )}
          </div>
        ) : !model ? (
          <div className="community-viewer__status" role="status">
            正在准备三维视图…
          </div>
        ) : (
          <div
            className="community-viewer__canvas"
            style={{ pointerEvents: !coarse || touchActive ? 'auto' : 'none' }}
          >
            <Canvas
              frameloop="demand"
              camera={{
                position: style.camera.defaultPosition,
                fov: style.camera.perspectiveFov,
              }}
              dpr={[1, 1.5]}
              fallback={
                <p role="alert" className="community-viewer__status">
                  当前浏览器无法显示 3D 预览。你仍可复制模型到工作台。
                </p>
              }
            >
              <Scene
                model={model}
                style={style}
                command={command}
                wireframe={wireframe}
                modelColors={modelColors}
                neutralColor={theme.colors.text.secondary}
                rotate={active && rotate && !reducedMotion && visible}
                interactive={
                  active && (!coarse || touchActive || (rotate && !reducedMotion && visible))
                }
                onInteract={() => setRotate(false)}
              />
            </Canvas>
          </div>
        )}
        {coarse && model && !error && (
          <Button
            className="community-viewer__touch"
            size="sm"
            aria-pressed={touchActive}
            onClick={() => {
              setRotate(false);
              setTouchActive((active) => !active);
            }}
          >
            {touchActive ? '退出触摸查看' : '触摸查看模型'}
          </Button>
        )}
      </div>
      <div className="community-viewer__toolbar" role="toolbar" aria-label="三维模型查看工具">
        <span className="community-viewer__label">3D</span>
        <IconButton
          variant="toolbar"
          title="适配模型 (0)"
          onClick={() => action('fit')}
          disabled={!model}
        >
          <TbArrowsMaximize size={16} />
        </IconButton>
        <CommunityViewerMenu label="视角">
          <Button
            size="sm"
            variant="ghost"
            disabled={!model}
            onClick={() => {
              setWireframe(false);
              setModelColors(true);
              setTouchActive(false);
              action('isometric');
            }}
          >
            重置视图
          </Button>
          {(Object.keys(VIEW_LABELS) as CommunityView[]).map((view) => (
            <Button
              key={view}
              size="sm"
              variant="ghost"
              onClick={() => action(view)}
              disabled={!model}
            >
              {VIEW_LABELS[view]}
            </Button>
          ))}
        </CommunityViewerMenu>
        <CommunityViewerMenu label="显示">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={wireframe}
            onClick={() => setWireframe((current) => !current)}
          >
            {wireframe ? '✓ ' : ''}线框
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={modelColors}
            onClick={() => setModelColors(true)}
          >
            {modelColors ? '✓ ' : ''}原始颜色
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={!modelColors}
            onClick={() => setModelColors(false)}
          >
            {!modelColors ? '✓ ' : ''}中性材质
          </Button>
        </CommunityViewerMenu>
        <IconButton
          variant="toolbar"
          title="缩小 (-)"
          onClick={() => action('zoom-out')}
          disabled={!model}
        >
          <TbZoomOut size={16} />
        </IconButton>
        <IconButton
          variant="toolbar"
          title="放大 (+)"
          onClick={() => action('zoom-in')}
          disabled={!model}
        >
          <TbZoomIn size={16} />
        </IconButton>
        <IconButton
          variant="toolbar"
          title={reducedMotion ? '已遵循减少动态偏好' : rotate ? '停止自动旋转' : '自动旋转'}
          aria-label="自动旋转"
          aria-pressed={rotate}
          disabled={!model || reducedMotion}
          onClick={() => setRotate((current) => !current)}
        >
          {rotate ? <TbPlayerPause size={16} /> : <TbPlayerPlay size={16} />}
        </IconButton>
        <span className="community-viewer__spacer" />
        <IconButton
          variant="toolbar"
          title={fullscreen ? '退出全屏' : '全屏查看'}
          aria-pressed={fullscreen}
          onClick={() => {
            if (onFullscreen) onFullscreen();
            else void toggleFullscreen();
          }}
        >
          {fullscreen ? <TbMinimize size={16} /> : <TbMaximize size={16} />}
        </IconButton>
      </div>
      <p id={hintId} className="community-viewer__hint">
        {coarse
          ? touchActive
            ? '单指旋转 · 双指缩放或平移 · 退出后可滑动页面'
            : '滑动浏览页面，点击「触摸查看模型」后可旋转和缩放'
          : '拖动旋转 · 滚轮缩放 · 右键平移 · 聚焦后方向键旋转，0 适配'}
      </p>
    </div>
  );
}
