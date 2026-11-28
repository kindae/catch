// Corps skinné : peau semi-réaliste + costume peint par régions (couleur de sommet R)
// et peintures corporelles (coordonnées du modèle au repos dans UV2).
shader_type spatial;
render_mode diffuse_burley, specular_schlick_ggx;

uniform vec4 skin_color : source_color = vec4(0.36, 0.22, 0.14, 1.0);
uniform vec4 paint_color : source_color = vec4(0.95, 0.92, 0.85, 1.0);
uniform int paint_pattern = 0;
uniform vec4 trunks_a : source_color = vec4(0.8, 0.07, 0.09, 1.0);
uniform vec4 trunks_b : source_color = vec4(0.97, 0.84, 0.1, 1.0);
uniform int trunks_pattern = 0;
uniform vec4 boots : source_color = vec4(0.1, 0.1, 0.1, 1.0);
uniform vec4 accent : source_color = vec4(0.97, 0.84, 0.1, 1.0);
uniform vec4 mask_a : source_color = vec4(0.05, 0.5, 0.9, 1.0);
uniform vec4 mask_b : source_color = vec4(0.97, 0.84, 0.1, 1.0);
uniform float flash = 0.0;
uniform vec4 glow_color : source_color = vec4(1.0, 0.6, 0.1, 1.0);
uniform float glow = 0.0;

varying float v_region;
varying vec2 v_rest;

void vertex() {
	v_region = COLOR.r;
	v_rest = UV2;
}

vec3 wax(vec2 p, vec3 a, vec3 b, int pat) {
	vec2 c = fract(p) - 0.5;
	if (pat == 0) {
		float r = length(c);
		return mix(a, b, step(0.5, fract(r * 6.0)) * step(r, 0.42));
	} else if (pat == 1) {
		return mix(a, b, step(0.5, fract((abs(c.x) + abs(c.y)) * 4.0)));
	}
	float z = abs(fract(p.x) - 0.5);
	return mix(a, vec3(0.05), step(abs(fract(p.y + z) - 0.5), 0.12));
}

float paint_mask(vec2 r) {
	float ax = abs(r.x);
	if (paint_pattern == 1) {
		// deux fines bandes de kaolin sur le haut des bras + points sur la poitrine
		float b1 = 1.0 - smoothstep(0.004, 0.008, abs(ax - 0.33));
		float b2 = 1.0 - smoothstep(0.004, 0.008, abs(ax - 0.36));
		float arm = max(b1, b2) * step(1.3, r.y);
		vec2 d = vec2(fract(r.x * 22.0) - 0.5, (r.y - 1.36) * 22.0);
		float dots = (1.0 - smoothstep(0.12, 0.2, length(d))) * step(ax, 0.12) * step(0.0, 0.5);
		return max(arm, dots);
	} else if (paint_pattern == 2) {
		// éclair en zigzag le long des bras
		float z = abs(fract(ax * 12.0) - 0.5) * 0.05;
		float arm = step(0.24, ax) * step(ax, 0.6) * (1.0 - smoothstep(0.004, 0.009, abs(r.y - 1.44 - z + 0.012)));
		return arm;
	}
	return 0.0;
}

void fragment() {
	vec3 col = skin_color.rgb;
	float rough = 0.5;
	float spec = 0.42;
	float pm = 0.0;
	if (v_region < 0.12) {
		pm = paint_mask(v_rest);
		col = mix(col, paint_color.rgb, pm * 0.9);
		col += sin(v_rest.x * 90.0) * sin(v_rest.y * 70.0) * 0.012;
	} else if (v_region < 0.37) {
		col = wax(v_rest * vec2(14.0, 14.0), trunks_a.rgb, trunks_b.rgb, trunks_pattern);
		rough = 0.75; spec = 0.3;
	} else if (v_region < 0.62) {
		col = boots.rgb;
		rough = 0.35; spec = 0.6;
	} else if (v_region < 0.87) {
		col = accent.rgb;
		rough = 0.6;
	} else {
		col = wax(v_rest * vec2(30.0, 30.0), mask_a.rgb, mask_b.rgb, 2);
		rough = 0.45;
	}
	ALBEDO = col;
	ROUGHNESS = rough;
	SPECULAR = spec;
	RIM = 0.35;
	RIM_TINT = 0.5;
	EMISSION = vec3(flash) * 0.9 + glow_color.rgb * glow * (pm * 2.5 + 0.08);
}
