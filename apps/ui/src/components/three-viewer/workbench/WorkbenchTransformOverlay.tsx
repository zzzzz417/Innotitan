import { useMemo, type CSSProperties } from 'react';
import * as THREE from 'three';
import { Button } from '../../ui';
import {
  measureKeyForHandle,
  type TransformOverlayProps,
  type TransformOverlayState,
} from './workbenchTransformOverlayTypes';
import './WorkbenchTransformOverlay.css';

export function WorkbenchTransformOverlay({
  box,
  mode = 'move',
  disabled = false,
  onCancelTransform,
  measureKey,
  editingDimension,
  editingRotation,
  rotationReadout,
  showRotationWheel,
  hideSelectionChrome,
  hideDimensionMarks,
  rotationWheelAxis,
  pinnedRotationWheelView,
  onBeginCameraDrag,
  onCameraWheel,
  onBeginTransform,
  onMoveTransform,
  onFinishTransform,
  onHoverMeasure,
  onPinMeasure,
  onBeginDimensionEdit,
  onEditingDimensionChange,
  onCommitDimensionEdit,
  onCancelDimensionEdit,
  onBeginRotationEdit,
  onEditingRotationChange,
  onCommitRotationEdit,
  onCancelRotationEdit,
}: TransformOverlayProps) {
  const marks = measureKey
    ? (box.dimensions[measureKey] ?? box.dimensions.default ?? [])
    : (box.dimensions.default ?? []);
  const visibleMarks = (hideDimensionMarks || disabled || mode !== 'scale' ? [] : marks).filter(
    (mark) => mark.key !== editingDimension?.key
  );
  const handleMeasureKey = (handle: TransformOverlayState['handles'][number]) =>
    measureKeyForHandle(handle.kind, handle.key, box);

  const protractorTicks = useMemo(() => {
    return Array.from({ length: 16 }, (_, index) => {
      const degrees = index * 22.5 - 90;
      const radians = THREE.MathUtils.degToRad(degrees);
      const major = index % 2 === 0;
      const outer = 94;
      const inner = major ? 80 : 86;
      return {
        key: `tick-${index}`,
        major,
        x1: Math.cos(radians) * inner,
        y1: Math.sin(radians) * inner,
        x2: Math.cos(radians) * outer,
        y2: Math.sin(radians) * outer,
      };
    });
  }, []);

  const activeAngle = rotationReadout?.angle ?? 0;
  const activeRadians =
    rotationReadout?.pointerAngle === undefined
      ? THREE.MathUtils.degToRad(activeAngle - 90)
      : THREE.MathUtils.degToRad(rotationReadout.pointerAngle);
  const activeLine = {
    x: Math.cos(activeRadians) * 92,
    y: Math.sin(activeRadians) * 92,
  };

  const pinnedWheel =
    pinnedRotationWheelView?.axis === rotationWheelAxis ? pinnedRotationWheelView : null;
  const plane = pinnedWheel?.plane ?? box.rotationPlanes[rotationWheelAxis];
  const wheel = pinnedWheel?.wheel ?? box.rotationWheels[rotationWheelAxis] ?? box.rotationWheel;

  return (
    <div
      className={`workbench-transform-overlay ${hideSelectionChrome ? 'hide-selection-chrome' : ''} ${disabled ? 'is-disabled' : ''}`}
      onPointerDownCapture={(event) => {
        if (event.button === 1 || event.button === 2) {
          onHoverMeasure(null);
          onPinMeasure(null);
          onBeginCameraDrag?.(event);
        }
      }}
      onWheelCapture={onCameraWheel}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {/* 360° Protractor Rotation Wheel */}
      {showRotationWheel && wheel && plane ? (
        <svg
          className={`workbench-rotation-protractor-plane axis-${rotationWheelAxis}`}
          aria-hidden="true"
          viewBox={`0 0 ${box.width} ${box.height}`}
          preserveAspectRatio="none"
          onPointerDown={(event) => {
            if (event.button === 0) {
              onBeginTransform('rotate', `rotate-wheel-${rotationWheelAxis}`, event);
            }
          }}
          onPointerMove={(event) =>
            onMoveTransform(event.clientX, event.clientY, event.shiftKey, event.altKey)
          }
          onPointerUp={onFinishTransform}
          onPointerCancel={onCancelTransform}
        >
          <g
            transform={`matrix(${plane.a} ${plane.b} ${plane.c} ${plane.d} ${plane.x} ${plane.y})`}
          >
            <circle className="workbench-rotation-protractor-outer" cx="0" cy="0" r="94" />
            <circle className="workbench-rotation-protractor-inner" cx="0" cy="0" r="68" />
            {protractorTicks.map((tick) => (
              <line
                key={tick.key}
                className={tick.major ? 'workbench-rotation-tick major' : 'workbench-rotation-tick'}
                x1={tick.x1}
                y1={tick.y1}
                x2={tick.x2}
                y2={tick.y2}
              />
            ))}
            <line className="workbench-rotation-zero-line" x1="0" y1="0" x2="0" y2="-92" />
            <line
              className="workbench-rotation-current-line"
              x1="0"
              y1="0"
              x2={activeLine.x}
              y2={activeLine.y}
            />
            <text className="workbench-rotation-zero-label" x="0" y="-75">
              0°
            </text>
          </g>
        </svg>
      ) : null}

      {/* 3D Bounding Box Guide Lines & Dimension Marks */}
      <svg
        className="workbench-transform-guides"
        viewBox={`0 0 ${box.width} ${box.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <marker
            id="workbench-dimension-arrow"
            markerWidth="8"
            markerHeight="8"
            refX="4"
            refY="4"
            orient="auto"
            markerUnits="strokeWidth"
          >
            <path d="M0 4 L8 0 L5.2 4 L8 8 Z" fill="var(--accent-primary, #3b82f6)" />
          </marker>
        </defs>

        {box.guides.map((line, index) => (
          <line
            key={`guide-${index}`}
            className="workbench-bbox-guide"
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
          />
        ))}

        {visibleMarks.map((mark) => (
          <g key={mark.key} className="workbench-dimension-mark">
            <line
              className="workbench-dimension-extension"
              x1={mark.e1x1}
              y1={mark.e1y1}
              x2={mark.e1x2}
              y2={mark.e1y2}
            />
            <line
              className="workbench-dimension-extension"
              x1={mark.e2x1}
              y1={mark.e2y1}
              x2={mark.e2x2}
              y2={mark.e2y2}
            />
            <line
              className="workbench-dimension-line"
              x1={mark.x1}
              y1={mark.y1}
              x2={mark.x2}
              y2={mark.y2}
            />
          </g>
        ))}
      </svg>

      {/* Clickable Dimension Badges */}
      {visibleMarks.map((mark) => (
        <Button
          key={`${mark.key}-label`}
          className="workbench-dimension-label"
          type="button"
          style={
            {
              '--overlay-x': `${mark.labelX}px`,
              '--overlay-y': `${mark.labelY}px`,
            } as CSSProperties
          }
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onBeginDimensionEdit(mark)}
          title="点击直接修改尺寸"
        >
          {mark.label}
        </Button>
      ))}

      {/* In-Viewport Direct Dimension Input */}
      {editingDimension ? (
        <input
          className="workbench-dimension-input"
          style={
            {
              '--overlay-x': `${editingDimension.x}px`,
              '--overlay-y': `${editingDimension.y}px`,
            } as CSSProperties
          }
          value={editingDimension.value}
          autoFocus
          inputMode="decimal"
          onPointerDown={(event) => event.stopPropagation()}
          onChange={(event) => onEditingDimensionChange(event.target.value)}
          onBlur={onCommitDimensionEdit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              onCommitDimensionEdit();
            }
            if (event.key === 'Escape') {
              onCancelDimensionEdit();
            }
          }}
        />
      ) : null}

      {/* In-Viewport Direct Rotation Input */}
      {editingRotation ? (
        <label
          className="workbench-rotation-edit"
          style={
            {
              '--overlay-x': `${editingRotation.x}px`,
              '--overlay-y': `${editingRotation.y}px`,
            } as CSSProperties
          }
        >
          <input
            value={editingRotation.value}
            autoFocus
            inputMode="decimal"
            onPointerDown={(event) => event.stopPropagation()}
            onChange={(event) => onEditingRotationChange(event.target.value)}
            onBlur={onCommitRotationEdit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                onCommitRotationEdit();
              }
              if (event.key === 'Escape') {
                onCancelRotationEdit();
              }
            }}
          />
          <span>°</span>
        </label>
      ) : null}

      {/* Transform handles use a dedicated visual language for each operation. */}
      {box.handles
        .filter((handle) =>
          mode === 'scale'
            ? handle.className.includes('scale-axis') || handle.className.includes('scale-uniform')
            : mode === 'move'
              ? handle.kind === 'move'
              : false
        )
        .map((handle) => (
          <Button
            key={handle.key}
            className={`workbench-transform-handle ${handle.className}`}
            style={
              {
                '--overlay-x': `${handle.x}px`,
                '--overlay-y': `${handle.y}px`,
                '--transform-handle-angle': `${handle.angle ?? 0}deg`,
              } as CSSProperties
            }
            title={handle.title}
            disabled={disabled}
            aria-disabled={disabled}
            aria-label={
              handle.kind === 'move'
                ? `移动 ${handle.key.endsWith('-x') ? 'X' : handle.key.endsWith('-y') ? 'Y' : 'Z'} 轴手柄`
                : handle.className.includes('scale-uniform')
                  ? '等比缩放手柄'
                  : handle.className.includes('scale-axis')
                    ? `缩放 ${handle.key.endsWith('-x') ? 'X' : handle.key.endsWith('-y') ? 'Y' : 'Z'} 轴手柄`
                    : '调整尺寸手柄'
            }
            onPointerEnter={(event) => {
              if (disabled) return;
              if ((event.buttons & 4) !== 0) {
                onHoverMeasure(null);
                return;
              }
              onHoverMeasure(handle.kind === 'lift' ? 'elevation' : handleMeasureKey(handle));
            }}
            onPointerLeave={() => onHoverMeasure(null)}
            onPointerDown={(event) => {
              if (disabled || event.button !== 0) return;
              onPinMeasure(handle.kind === 'lift' ? 'elevation' : handleMeasureKey(handle));
              onBeginTransform(handle.kind, handle.key, event);
            }}
            onPointerMove={(event) =>
              onMoveTransform(event.clientX, event.clientY, event.shiftKey, event.altKey)
            }
            onPointerUp={onFinishTransform}
            onPointerCancel={onCancelTransform}
          >
            {handle.kind === 'move' ? (
              <span className="workbench-axis-label" aria-hidden="true">
                {handle.key.replace('move-', '').toUpperCase()}
              </span>
            ) : handle.className.includes('scale-axis') ? (
              <span className="workbench-scale-label" aria-hidden="true">
                {handle.key.replace('scale-', '').toUpperCase()}
              </span>
            ) : null}
          </Button>
        ))}

      {/* Rotate Handles for X, Y, Z */}
      {(mode === 'rotate' ? box.rotateHandles : []).map((handle) => (
        <Button
          key={handle.key}
          className={`workbench-rotate-handle ${handle.className}`}
          style={
            {
              '--overlay-x': `${handle.x}px`,
              '--overlay-y': `${handle.y}px`,
              '--rotate-plane-a': handle.plane.a,
              '--rotate-plane-b': handle.plane.b,
              '--rotate-plane-c': handle.plane.c,
              '--rotate-plane-d': handle.plane.d,
            } as CSSProperties
          }
          title={`绕 ${handle.key.includes('-x') ? 'X' : handle.key.includes('-y') ? 'Y' : 'Z'} 轴旋转`}
          disabled={disabled}
          aria-disabled={disabled}
          aria-label={`旋转 ${handle.key.includes('-x') ? 'X' : handle.key.includes('-y') ? 'Y' : 'Z'} 轴手柄`}
          onPointerDown={(event) => {
            if (!disabled && event.button === 0) {
              onBeginTransform('rotate', handle.key, event);
            }
          }}
          onPointerMove={(event) =>
            onMoveTransform(event.clientX, event.clientY, event.shiftKey, event.altKey)
          }
          onPointerUp={onFinishTransform}
          onPointerCancel={onCancelTransform}
          onDoubleClick={(event) => {
            if (disabled) return;
            event.stopPropagation();
            onBeginRotationEdit(handle.key, handle.x + 34, handle.y - 28);
          }}
        >
          <span className="workbench-rotate-handle-icon" aria-hidden="true">
            {handle.key.replace('rotate-', '').toUpperCase()}
          </span>
        </Button>
      ))}

      {/* Rotation Readout Pill */}
      {!hideDimensionMarks && rotationReadout ? (
        <div
          className="workbench-rotation-readout"
          style={
            {
              '--overlay-x': `${rotationReadout.x}px`,
              '--overlay-y': `${rotationReadout.y}px`,
            } as CSSProperties
          }
        >
          {rotationReadout.text}
        </div>
      ) : null}
    </div>
  );
}
