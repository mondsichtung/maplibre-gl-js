import {existsSync} from 'fs';
import {fileURLToPath} from 'url';
import {dirname, join, relative} from 'path';

import type {Plugin} from 'rolldown';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Exports that throw when called or constructed, standing in for code the build leaves out. */
function unavailable(...names: string[]): string {
    return names.map(name => `export function ${name}() { throw new Error('${name} is left out of this build, see build/slim.ts'); }\n`).join('');
}

/** Type guards for a layer type the build leaves out, which no layer can then be. */
function neverLayer(...names: string[]): string {
    return names.map(name => `export const ${name} = () => false;\n`).join('');
}

/**
 * Programs whose shaders the build empties, so compiling one fails: those of what {@link STUBS} leaves out, and the
 * patterns, line gradients, layer blending and fog, which neither MoonStalkers style nor its unpitched camera reaches.
 */
const UNUSED_SHADERS = [
    'background_pattern', 'circle', 'collision_box', 'collision_circle', 'color_relief', 'debug', 'fill_extrusion_pattern',
    'fog', 'heatmap', 'heatmap_texture', 'hillshade', 'hillshade_prepare', 'layer_composite', 'line_gradient',
    'line_gradient_sdf', 'line_pattern', 'terrain', 'terrain_depth', 'terrain_height',
];

/**
 * What the MoonStalkers build replaces, by path from the repository root: style validation, which passes everything; the
 * circle, heatmap, hillshade and color-relief layers; terrain and raster-dem sources; video and canvas sources; the
 * hash, attribution and logo controls; the debug overlays; and the {@link UNUSED_SHADERS}.
 */
const STUBS: Record<string, string> = {
    'src/style/validate_style.ts': `
const noErrors = () => [];
export const validateStyle = Object.assign(noErrors, {source: noErrors, sprite: noErrors, glyphs: noErrors, layer: noErrors,
    light: noErrors, sky: noErrors, terrain: noErrors, filter: noErrors, paintProperty: noErrors, layoutProperty: noErrors});
export const SPEC_SOURCE_TYPES = new Set();
export const validateStyleAndEmit = () => false;
export const emitValidationErrors = () => false;
export const validateAndEmit = () => false;
`,
    'src/style/style_layer/circle_style_layer.ts': unavailable('CircleStyleLayer') + neverLayer('isCircleStyleLayer'),
    'src/style/style_layer/heatmap_style_layer.ts': unavailable('HeatmapStyleLayer') + neverLayer('isHeatmapStyleLayer'),
    'src/style/style_layer/hillshade_style_layer.ts': unavailable('HillshadeStyleLayer') + neverLayer('isHillshadeStyleLayer'),
    'src/style/style_layer/color_relief_style_layer.ts': unavailable('ColorReliefStyleLayer') + neverLayer('isColorReliefStyleLayer'),
    'src/webgl/draw/draw_circle.ts': unavailable('drawCircles'),
    'src/webgl/draw/draw_heatmap.ts': unavailable('drawHeatmap'),
    'src/webgl/draw/draw_hillshade.ts': unavailable('drawHillshade'),
    'src/webgl/draw/draw_color_relief.ts': unavailable('drawColorRelief'),
    'src/webgl/program/circle_program.ts': unavailable('circleUniforms'),
    'src/webgl/program/heatmap_program.ts': unavailable('heatmapUniforms', 'heatmapTextureUniforms'),
    'src/webgl/program/hillshade_program.ts': unavailable('hillshadeUniforms', 'hillshadePrepareUniforms'),
    'src/webgl/program/color_relief_program.ts': unavailable('colorReliefUniforms'),
    'src/render/terrain.ts': unavailable('Terrain'),
    'src/webgl/draw/draw_terrain.ts': unavailable('drawTerrain', 'drawTerrainHeightMap', 'drawDepth'),
    'src/source/raster_dem_tile_source.ts': unavailable('RasterDEMTileSource'),
    'src/source/raster_dem_tile_worker_source.ts': unavailable('RasterDEMTileWorkerSource'),
    'src/source/video_source.ts': unavailable('VideoSource'),
    'src/source/canvas_source.ts': unavailable('CanvasSource'),
    'src/ui/hash.ts': unavailable('Hash'),
    'src/ui/control/attribution_control.ts': `${unavailable('AttributionControl')}export const defaultAttributionControlOptions = {};\n`,
    'src/ui/control/logo_control.ts': unavailable('LogoControl'),
    'src/webgl/draw/draw_debug.ts': unavailable('drawDebug', 'drawDebugPadding', 'selectDebugSource'),
    'src/webgl/draw/draw_collision_debug.ts': unavailable('drawCollisionDebug'),
    ...Object.fromEntries(UNUSED_SHADERS.flatMap(name => ['vertex', 'fragment'].map(stage =>
        [`src/shaders/glsl/${name}.${stage}.glsl.g.ts`, 'export default \'\';\n']))),
};

/**
 * Leaves out of the bundle what MoonStalkers never reaches, by loading each module in {@link STUBS} as its stub. A
 * stub missing an export the bundle imports fails the build, and so does a stubbed module that no longer exists.
 */
export function slim(): Plugin {
    return {
        name: 'slim',
        buildStart() {
            const missing = Object.keys(STUBS).filter(file => !existsSync(join(ROOT, file)));
            if (missing.length) this.error(`build/slim.ts stubs modules that do not exist: ${missing.join(', ')}`);
        },
        load(id) {
            return STUBS[relative(ROOT, id)];
        },
    };
}
