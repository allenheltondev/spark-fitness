export { SparkPose, type SparkPoseProps, type SparkProp } from './art/SparkPose';
export { DEFAULT_MANIFEST, POSED_MANIFEST, SPRITE_SHEET } from './clips';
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
  MOMENTS,
  MOTIONS,
  validateManifest,
  type Atlas,
  type ClipDefinition,
  type ClipManifest,
  type ClipProp,
  type ManifestResult,
  type Moment,
  type Motion,
} from './manifest';
export { REDUCED_MOTION_QUERY, useReducedMotion } from './motion';
export {
  createClipSelector,
  createRandom,
  defaultClip,
  type ClipQuery,
  type ClipSelector,
  type Random,
} from './selection';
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
export {
  createCelebrationLog,
  propForExercise,
  REST_DAY_SCENES,
  REST_PREVIEW_MS,
  restDayClipId,
  restDayScene,
  restPreviewEnergy,
  sleepTapClipId,
  type CelebrationLog,
  type CelebrationStorage,
  type RestDayScene,
  type RestPreview,
} from './transitions';
export { useSleepTap, type SleepTap } from './useSleepTap';
