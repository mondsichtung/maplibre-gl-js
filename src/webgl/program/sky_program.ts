import {UniformColor, Uniform1f, Uniform2f, Uniform3f, UniformMatrix4f} from '../uniform_binding.ts';
import {getMercatorHorizon} from '../../geo/projection/mercator_utils.ts';
import {getAtmosphereAltitudeBlend, getGlobeCenterInViewSpace, getGlobeRadiusPixels} from '../../geo/projection/globe_utils.ts';
import {type mat4, vec3, vec4} from 'gl-matrix';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {renderedProjectedCamera} from '../../camera/projected_camera.ts';
import {clamp, createVec4f64} from '../../util/util.ts';

import type {Color} from '@maplibre/maplibre-gl-style-spec';
import type {SkyPropsPossiblyEvaluated} from '../../style/sky_properties.g.ts';
import type {UniformLocations} from '../uniform_binding.ts';
import type {Context} from '../../webgl/context.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';

export type SkyUniformsType = {
    'u_sky_color': UniformColor;
    'u_horizon_color': UniformColor;
    'u_horizon': Uniform2f;
    'u_horizon_normal': Uniform2f;
    'u_sky_horizon_blend': Uniform1f;
    'u_sky_blend': Uniform1f;
    'u_inv_proj_matrix': UniformMatrix4f;
    'u_globe_position': Uniform3f;
    'u_globe_radius': Uniform1f;
    'u_atmosphere_blend': Uniform1f;
};

const skyUniforms = (context: Context, locations: UniformLocations): SkyUniformsType => ({
    'u_sky_color': new UniformColor(context, locations.u_sky_color),
    'u_horizon_color': new UniformColor(context, locations.u_horizon_color),
    'u_horizon': new Uniform2f(context, locations.u_horizon),
    'u_horizon_normal': new Uniform2f(context, locations.u_horizon_normal),
    'u_sky_horizon_blend': new Uniform1f(context, locations.u_sky_horizon_blend),
    'u_sky_blend': new Uniform1f(context, locations.u_sky_blend),
    'u_inv_proj_matrix': new UniformMatrix4f(context, locations.u_inv_proj_matrix),
    'u_globe_position': new Uniform3f(context, locations.u_globe_position),
    'u_globe_radius': new Uniform1f(context, locations.u_globe_radius),
    'u_atmosphere_blend': new Uniform1f(context, locations.u_atmosphere_blend),
});

/** Minimum `sin(pitch)` for projecting the ground far plane onto the screen without dividing near 0 or 180 degrees. */
const MIN_PITCH_SIN = 1e-6;

/** CSS-pixel overlap behind the ground far-clip edge so the sky leaves no transparent 1-pixel crack. */
const HORIZON_OVERLAP_PX = 1;

/**
 * Pixel height of the mercator sky horizon above screen center, matching where the ground meets the far clipping
 * plane when `farZ` reaches past `getMercatorHorizon` (for example at high zoom or pitch above 90 degrees).
 */
function getMercatorSkyHorizon(projectedCamera: ProjectedCamera): number {
    const mercatorHorizon = getMercatorHorizon(projectedCamera);
    const rendered = renderedProjectedCamera(projectedCamera);
    if (rendered.projection !== 'mercator') return mercatorHorizon;
    const sinPitch = Math.sin(rendered.pitchInRadians);
    if (sinPitch <= MIN_PITCH_SIN) return mercatorHorizon;
    const cosPitch = Math.cos(rendered.pitchInRadians);
    const groundElevation = Math.min(0, rendered.elevation, rendered.minElevationForCurrentTile);
    const cameraHeightPx = rendered.cameraToCenterDistance * cosPitch + (rendered.elevation - groundElevation) * rendered.pixelsPerMeter;
    if (cameraHeightPx <= 0) return mercatorHorizon;
    const farHorizon = rendered.cameraToCenterDistance * (cosPitch - cameraHeightPx / rendered.farZ) / sinPitch - HORIZON_OVERLAP_PX;
    return Math.max(mercatorHorizon, farHorizon);
}

export type SkyHorizonUniforms = {
    'u_horizon': [number, number];
    'u_horizon_normal': [number, number];
    'u_sky_horizon_blend': number;
};

/**
 * Screen-space horizon line and blend width shared by the sky and fog shaders.
 */
export function getSkyHorizonUniforms(
    sky: Readonly<SkyPropsPossiblyEvaluated>,
    projectedCamera: ProjectedCamera,
    pixelRatio: number
): SkyHorizonUniforms {
    const cosRoll = Math.cos(projectedCamera.rollInRadians);
    const sinRoll = Math.sin(projectedCamera.rollInRadians);
    const mercatorHorizon = getMercatorSkyHorizon(projectedCamera);
    return {
        'u_horizon': [
            (projectedCamera.width / 2 - mercatorHorizon * sinRoll) * pixelRatio,
            (projectedCamera.height / 2 + mercatorHorizon * cosRoll) * pixelRatio,
        ],
        'u_horizon_normal': [-sinRoll, cosRoll],
        'u_sky_horizon_blend': (sky['sky-horizon-blend'] * projectedCamera.height / 2) * pixelRatio,
    };
}

/** What {@link skyUniformValues} sets the sky shader's uniforms to. */
export type SkyUniformValues = SkyHorizonUniforms & {
    'u_sky_color': Color;
    'u_horizon_color': Color;
    'u_sky_blend': number;
    'u_inv_proj_matrix': mat4;
    'u_globe_position': vec3;
    'u_globe_radius': number;
    'u_atmosphere_blend': number;
};

const skyUniformValues = (sky: Readonly<SkyPropsPossiblyEvaluated>, projectedCamera: ProjectedCamera, pixelRatio: number): SkyUniformValues => {
    const projectionData = getCameraMath(projectedCamera).getProjectionData(projectedCamera, {overscaledTileID: null, applyGlobeMatrix: true, applyTerrainMatrix: true});
    const skyBlend = projectionData.projectionTransition;
    const globePosition = getGlobeCenterInViewSpace(projectedCamera);
    const globeRadius = getGlobeRadiusPixels(projectedCamera.worldSize, projectedCamera.center.lat);
    return {
        'u_sky_color': sky['sky-color'],
        'u_horizon_color': sky['horizon-color'],
        ...getSkyHorizonUniforms(sky, projectedCamera, pixelRatio),
        'u_sky_blend': skyBlend,
        'u_inv_proj_matrix': projectedCamera.inverseProjectionMatrix,
        'u_globe_position': globePosition,
        'u_globe_radius': globeRadius,
        'u_atmosphere_blend': sky['atmosphere-blend'] * getAtmosphereAltitudeBlend(vec3.length(globePosition) - globeRadius, globeRadius),
    };
};

/** The corners of the full-screen quad the sky is drawn on, in clip space. */
const SKY_QUAD_CORNERS: ReadonlyArray<[number, number]> = [[-1, -1], [1, -1], [-1, 1], [1, 1]];

/**
 * The largest flat-sky `blend` the shader computes over a `width` by `height` device-pixel viewport. The blend is
 * linear in the pixel, so its largest value is at a corner.
 */
function getMaxFlatSkyBlend(uniforms: SkyUniformValues, width: number, height: number): number {
    const [horizonX, horizonY] = uniforms['u_horizon'];
    const [normalX, normalY] = uniforms['u_horizon_normal'];
    return Math.max(...[0, width].flatMap(x => [0, height].map(y => (y - horizonY) * normalY + (x - horizonX) * normalX)));
}

/**
 * The largest globe-sky `blend` the shader computes over the sky quad, or `Infinity` when it cannot be bounded. The
 * view directions within an angle below 90 degrees of the globe center form a convex cone, and the quad interpolates
 * its view direction linearly, so the angle, and with it the blend, is largest at a corner.
 */
function getMaxGlobeSkyBlend(uniforms: SkyUniformValues, cameraToCenterDistance: number, pixelRatio: number): number {
    const globePosition = uniforms['u_globe_position'];
    const globeDistance = vec3.length(globePosition);
    const direction = createVec4f64();
    const maxAngleToGlobeCenter = Math.max(...SKY_QUAD_CORNERS.map(([x, y]) => {
        vec4.transformMat4(direction, [x, y, 0, 1], uniforms['u_inv_proj_matrix']);
        const ray = vec3.fromValues(direction[0], direction[1], direction[2]);
        return Math.acos(clamp(vec3.dot(ray, globePosition) / (vec3.length(ray) * globeDistance), -1, 1));
    }));
    if (maxAngleToGlobeCenter >= Math.PI / 2) return Infinity;
    const horizonAngle = Math.asin(Math.min(uniforms['u_globe_radius'] / globeDistance, 1));
    return ((maxAngleToGlobeCenter - horizonAngle) * cameraToCenterDistance + 1) * pixelRatio;
}

/**
 * Whether the sky shader colors no pixel with these uniforms, so the sky pass can be skipped: its `blend`, a mix of the
 * flat and the globe sky's, is at most 0 everywhere, or the globe is drawn alone with the camera above the atmosphere,
 * where the sky is transparent.
 */
function isSkyInvisible(uniforms: SkyUniformValues, projectedCamera: ProjectedCamera, pixelRatio: number): boolean {
    const skyBlend = uniforms['u_sky_blend'];
    const globePosition = uniforms['u_globe_position'];
    const globeRadius = uniforms['u_globe_radius'];
    if (skyBlend >= 1 && getAtmosphereAltitudeBlend(vec3.length(globePosition) - globeRadius, globeRadius) >= 1) return true;
    let maxBlend = (1 - skyBlend) * getMaxFlatSkyBlend(uniforms, projectedCamera.width * pixelRatio, projectedCamera.height * pixelRatio);
    if (skyBlend > 0) maxBlend += skyBlend * getMaxGlobeSkyBlend(uniforms, projectedCamera.cameraToCenterDistance, pixelRatio);
    return maxBlend <= 0;
}

export {skyUniforms, skyUniformValues, isSkyInvisible};
