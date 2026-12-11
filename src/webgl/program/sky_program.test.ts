import {describe, expect, test} from 'vitest';
import {vec3, vec4} from 'gl-matrix';
import {isSkyInvisible, skyUniformValues} from './sky_program.ts';
import {Sky} from '../../style/sky.ts';
import {createTestCamera, type TestCameraOptions} from '../../util/test/util.ts';
import {clamp} from '../../util/util.ts';

import type {CameraContext} from '../../camera/camera_context.ts';
import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {SkyUniformValues} from './sky_program.ts';

const PIXEL_RATIO = 2;
const SAMPLES_PER_AXIS = 64;

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

/** Whether `sky.fragment.glsl` gives the pixel at device coordinates `x`, `y` (from the bottom left) any color. */
function shaderColorsPixel(uniforms: SkyUniformValues, cameraToCenterDistance: number, width: number, height: number, x: number, y: number): boolean {
    const [horizonX, horizonY] = uniforms['u_horizon'];
    const [normalX, normalY] = uniforms['u_horizon_normal'];
    const skyBlend = uniforms['u_sky_blend'];
    let blend = (y - horizonY) * normalY + (x - horizonX) * normalX;
    let opacity = 1;
    if (skyBlend > 0) {
        const direction = vec4.transformMat4(vec4.create(), [x / width * 2 - 1, y / height * 2 - 1, 0, 1], uniforms['u_inv_proj_matrix']);
        const ray = vec3.normalize(vec3.create(), [direction[0], direction[1], direction[2]]);
        const globePosition = uniforms['u_globe_position'];
        const globeRadius = uniforms['u_globe_radius'];
        const globeDistance = vec3.length(globePosition);
        const angleToGlobeCenter = Math.acos(clamp(vec3.dot(ray, globePosition) / globeDistance, -1, 1));
        const horizonAngle = Math.asin(Math.min(globeRadius / globeDistance, 1));
        const globeBlend = ((angleToGlobeCenter - horizonAngle) * cameraToCenterDistance + 1) * PIXEL_RATIO;
        blend += (globeBlend - blend) * skyBlend;
        const closestApproach = Math.max(vec3.dot(ray, globePosition), 0);
        const lowestAltitude = Math.sqrt(Math.max(globeDistance * globeDistance - closestApproach * closestApproach, 0)) - globeRadius;
        const atmosphereHeight = globeRadius * 100000 / 6371000;
        const insideAtmosphere = 1 - smoothstep(atmosphereHeight, 10 * atmosphereHeight, globeDistance - globeRadius);
        const throughAtmosphere = 1 - smoothstep(0, atmosphereHeight, lowestAltitude);
        opacity = insideAtmosphere * throughAtmosphere * (1 - uniforms['u_atmosphere_blend']);
    }
    return blend > 0 && 1 + (opacity - 1) * skyBlend > 0;
}

/** Runs the check and the shader over a grid of pixel centers for a camera with the given options and context. */
function drawSky(options: TestCameraOptions, context: Partial<CameraContext>): {skipped: boolean; colorsAnyPixel: boolean} {
    const {projectedCamera} = createTestCamera({width: 800, height: 600, maxPitch: 85, ...options}, context);
    const sky = new Sky({}, {});
    sky.recalculate({zoom: projectedCamera.zoom, zoomHistory: {}} as EvaluationParameters);
    const uniforms = skyUniformValues(sky.getEvaluated(), projectedCamera, PIXEL_RATIO);
    const width = projectedCamera.width * PIXEL_RATIO;
    const height = projectedCamera.height * PIXEL_RATIO;
    let colorsAnyPixel = false;
    for (let i = 0; i < SAMPLES_PER_AXIS && !colorsAnyPixel; i++) {
        for (let j = 0; j < SAMPLES_PER_AXIS && !colorsAnyPixel; j++) {
            const x = (i + 0.5) / SAMPLES_PER_AXIS * width;
            const y = (j + 0.5) / SAMPLES_PER_AXIS * height;
            colorsAnyPixel = shaderColorsPixel(uniforms, projectedCamera.cameraToCenterDistance, width, height, x, y);
        }
    }
    return {skipped: isSkyInvisible(uniforms, projectedCamera, PIXEL_RATIO), colorsAnyPixel};
}

describe('isSkyInvisible', () => {
    test('skips the flat sky while the horizon is above the viewport', () => {
        expect(drawSky({zoom: 3, pitch: 0}, {projection: 'mercator'})).toEqual({skipped: true, colorsAnyPixel: false});
    });

    test('draws the flat sky once the horizon is on screen', () => {
        expect(drawSky({zoom: 3, pitch: 80}, {projection: 'mercator'})).toEqual({skipped: false, colorsAnyPixel: true});
    });

    test('skips the globe sky above the atmosphere', () => {
        expect(drawSky({zoom: 1, pitch: 0}, {projection: 'vertical-perspective'})).toEqual({skipped: true, colorsAnyPixel: false});
    });

    test('skips the globe sky inside the atmosphere while the globe fills the viewport', () => {
        expect(drawSky({zoom: 8, pitch: 0}, {projection: 'vertical-perspective'})).toEqual({skipped: true, colorsAnyPixel: false});
    });

    test('draws the globe sky inside the atmosphere once the horizon is on screen', () => {
        expect(drawSky({zoom: 8, pitch: 80}, {projection: 'vertical-perspective'})).toEqual({skipped: false, colorsAnyPixel: true});
    });

    test('skips the sky halfway through the projection transition, where the flat horizon outweighs the globe', () => {
        expect(drawSky({zoom: 1, pitch: 0}, {projection: 'globe', projectionTransition: 0.5})).toEqual({skipped: true, colorsAnyPixel: false});
    });

    test('draws the sky around the globe near the end of the projection transition', () => {
        expect(drawSky({zoom: 1, pitch: 0}, {projection: 'globe', projectionTransition: 0.999})).toEqual({skipped: false, colorsAnyPixel: true});
    });

    test('skips the sky halfway through the projection transition while the globe fills the viewport', () => {
        expect(drawSky({zoom: 8, pitch: 0}, {projection: 'globe', projectionTransition: 0.5})).toEqual({skipped: true, colorsAnyPixel: false});
    });
});
