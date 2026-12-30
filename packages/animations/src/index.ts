export { SparkPose, type SparkPoseProps, type SparkProp } from './art/SparkPose';
export { DEFAULT_MANIFEST } from './clips';
export {
  AnimationController,
  atlasKeyframes,
  loadImageAtlas,
  type AtlasLoader,
  type ControllerOptions,
  type PlayResult,
  type PlayTargets,
  type Point,
} from './controller';
export {
  MOTIONS,
  validateManifest,
  type Atlas,
  type ClipDefinition,
  type ClipManifest,
  type ManifestResult,
  type Motion,
} from './manifest';
export { REDUCED_MOTION_QUERY, useReducedMotion } from './motion';
export { createClipSelector, createRandom, type ClipSelector, type Random } from './selection';
export { Spark, type SparkProps } from './Spark';
export { SparkStage, type SparkStageProps } from './SparkStage';
export {
  describeSpark,
  EMOTIONS,
  ENERGIES,
  ENERGY_LABELS,
  type Emotion,
  type Energy,
} from './types';
