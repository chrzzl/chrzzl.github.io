import {
	Vector2,
	Vector3
} from 'three';

/**
 * Shaders to render 3D volumes using raycasting.
 * The applied techniques are based on similar implementations in the Visvis and Vispy projects.
 * This is not the only approach, therefore it's marked 1.
 */

const VolumeRenderShader1 = {

	uniforms: {
		'u_size': { value: new Vector3( 1, 1, 1 ) },
		'u_renderstyle': { value: 0 },
		'u_renderthreshold': { value: 0.5 },
		'u_clim': { value: new Vector2( 1, 1 ) },
		'u_data': { value: null },
		'u_cmdata': { value: null },
		'u_density': { value: 0.25 },
		'u_cut': { value: 0.0 },
		'u_cutnormal': { value: new Vector3( 0, 0, 1 ) },
		'u_fade': { value: 1.0 }
	},

	vertexShader: /* glsl */`

		varying vec4 v_nearpos;
		varying vec4 v_farpos;
		varying vec3 v_position;
		varying vec4 v_cam_origin;

		void main() {
				// Prepare transforms to map to "camera view". See also:
				// https://threejs.org/docs/#api/renderers/webgl/WebGLProgram
				mat4 viewtransformf = modelViewMatrix;
				mat4 viewtransformi = inverse(modelViewMatrix);

				// Project local vertex coordinate to camera position. Then do a step
				// backward (in cam coords) to the near clipping plane, and project back. Do
				// the same for the far clipping plane. This gives us all the information we
				// need to calculate the ray and truncate it to the viewing cone.
				vec4 position4 = vec4(position, 1.0);
				vec4 pos_in_cam = viewtransformf * position4;

				v_cam_origin = viewtransformi * vec4(0.0, 0.0, 0.0, 1.0);

				// Intersection of ray and near clipping plane (z = -1 in clip coords)
				pos_in_cam.z = -pos_in_cam.w;
				v_nearpos = viewtransformi * pos_in_cam;

				// Intersection of ray and far clipping plane (z = +1 in clip coords)
				pos_in_cam.z = pos_in_cam.w;
				v_farpos = viewtransformi * pos_in_cam;

				// Set varyings and output pos
				v_position = position;
				gl_Position = projectionMatrix * viewMatrix * modelMatrix * position4;
		}`,

	fragmentShader: /* glsl */`

				precision highp float;
				precision mediump sampler3D;

				uniform vec3 u_size;
				uniform int u_renderstyle;
				uniform float u_renderthreshold;
				uniform vec2 u_clim;

				uniform sampler3D u_data;
				uniform sampler2D u_cmdata;
				uniform float u_density;	// volume mode: opacity per sample of the densest values
				uniform float u_cut;		// 0 = whole volume; towards 1, slices away more and more
				uniform vec3 u_cutnormal;	// volume coordinates: the side that is cut away first
				uniform float u_fade;		// overall opacity, for fading in after loading
				// Lighting: half the classic tinted Phong, half the neutral light with
				// rim light and ambient occlusion (the mix that looked best)
				const float LIGHTING_MIX = 0.5;

				varying vec3 v_position;
				varying vec4 v_nearpos;
				varying vec4 v_farpos;
				varying vec4 v_cam_origin;

				// The maximum distance through our rendering volume is sqrt(3).
				// Upper bound for the ray-marching loops, in samples. Set per material from
				// the volume's size (volumeStepLimit in shared/vrScene.js): a ray through
				// the box is at most its diagonal long. 887 covers up to 512^3.
				#ifndef MAX_STEPS
				#define MAX_STEPS 887
				#endif
				const int REFINEMENT_STEPS = 4;
				const int BISECTION_STEPS = 5;
				const int AO_SAMPLES = 4;
				// Ray step in voxels. 2 rather than 1: half the samples, ~1.5x the frame
				// rate, and the per-pixel jitter keeps it free of banding.
				const float relative_step_size = 2.0;
				const vec4 ambient_color = vec4(0.2, 0.4, 0.2, 1.0);
				const vec4 diffuse_color = vec4(0.8, 0.2, 0.2, 1.0);
				const vec4 specular_color = vec4(1.0, 1.0, 1.0, 1.0);
				const float shininess = 600.0;

				void cast_mip(vec3 start_loc, vec3 step, int nsteps, vec3 view_ray);
				void cast_iso(vec3 start_loc, vec3 step, int nsteps, vec3 view_ray);
				void cast_volume(vec3 start_loc, vec3 step, int nsteps);

				float sample1(vec3 texcoords);
				vec4 apply_colormap(float val);
				vec4 add_lighting(float val, vec3 loc, vec3 step, vec3 view_ray);


				void main() {
						// Normalize clipping plane info
						vec3 farpos = v_farpos.xyz / v_farpos.w;
						vec3 nearpos = v_nearpos.xyz / v_nearpos.w;

						// Calculate unit vector pointing in the view direction through this fragment.
						vec3 view_ray = normalize(nearpos.xyz - farpos.xyz);
						view_ray = -normalize(v_cam_origin.xyz - v_position);

						// Compute the (negative) distance to the front surface or near clipping plane.
						// v_position is the back face of the cuboid, so the initial distance calculated in the dot
						// product below is the distance from near clip plane to the back of the cuboid
						float distance = dot(nearpos - v_position, view_ray);
						distance = max(distance, min((-0.5 - v_position.x) / view_ray.x,
																				(u_size.x - 0.5 - v_position.x) / view_ray.x));
						distance = max(distance, min((-0.5 - v_position.y) / view_ray.y,
																				(u_size.y - 0.5 - v_position.y) / view_ray.y));
						distance = max(distance, min((-0.5 - v_position.z) / view_ray.z,
																				(u_size.z - 0.5 - v_position.z) / view_ray.z));

						// Now we have the starting position on the front surface
						vec3 front = v_position + view_ray * distance;

						// Decide how many steps to take
						int nsteps = int(-distance / relative_step_size + 0.5);
						if ( nsteps < 1 )
								discard;

						// Get starting location and step vector in texture coordinates
						vec3 step = ((v_position - front) / u_size) / float(nsteps);
						vec3 start_loc = front / u_size;

						// Start each ray a different fraction of a step deep (interleaved
						// gradient noise): turns the banding of a fixed sampling grid into
						// fine, even noise.
						start_loc += step * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

						// Cutting: a plane fixed to the volume, normal u_cutnormal, moved from
						// beyond its cut side (u_cut 0) through it. The ray is just shortened
						// to the part on the kept side, which skips samples rather than
						// adding work.
						if (u_cut > 0.0) {
								vec3 center = 0.5 * u_size;
								float plane = mix(0.5, -0.5, u_cut) * length(u_size);
								// signed distance beyond the plane at the ray start, change per step
								float d0 = dot(start_loc * u_size - center, u_cutnormal) - plane;
								float dd = dot(step * u_size, u_cutnormal);
								if (abs(dd) < 1e-6) {
										if (d0 > 0.0) discard;		// ray parallel to the plane, on the cut side
								} else if (dd < 0.0) {
										// entering from the cut side: start where the ray crosses the plane
										float skip = max(ceil(d0 / -dd), 0.0);
										if (skip >= float(nsteps)) discard;
										start_loc += step * skip;
										nsteps -= int(skip);
								} else {
										// leaving towards the cut side: stop at the plane
										float keep = floor(-d0 / dd) + 1.0;
										if (keep < 1.0) discard;
										nsteps = min(nsteps, int(keep));
								}
						}

						// For testing: show the number of steps. This helps to establish
						// whether the rays are correctly oriented
						// gl_FragColor = vec4(0.0, float(nsteps) / 1.0 / u_size.x, 1.0, 1.0);
						// gl_FragColor = vec4(farpos/u_size.x, 1.0);
						gl_FragColor = vec4(-view_ray, 1.0);
						
						// gl_FragColor = vec4(v_position / u_size.x, 1.0);
						// gl_FragColor = vec4(v_cam_origin.x, v_cam_origin.y, 0.0, 1.0);
						// return;

						if (u_renderstyle == 0)
								cast_mip(start_loc, step, nsteps, view_ray);
						else if (u_renderstyle == 1)
								cast_iso(start_loc, step, nsteps, view_ray);
						else
								cast_volume(start_loc, step, nsteps);

						gl_FragColor.a *= u_fade;
						if (gl_FragColor.a < 0.01)
								discard;
				}


				float sample1(vec3 texcoords) {
						/* Sample float value from a 3D texture. Assumes intensity data. */
						return texture(u_data, texcoords.xyz).r;
				}


				vec4 apply_colormap(float val) {
						val = (val - u_clim[0]) / (u_clim[1] - u_clim[0]);
						return texture2D(u_cmdata, vec2(val, 0.5));
				}


				// Surface crossing between a point below the threshold (lo) and one
				// above it (hi), found by bisection.
				vec3 refine_crossing(vec3 lo, vec3 hi) {
						for (int i = 0; i < BISECTION_STEPS; i++) {
								vec3 mid = 0.5 * (lo + hi);
								if (sample1(mid) > u_renderthreshold) hi = mid; else lo = mid;
						}
						return hi;
				}


				void cast_mip(vec3 start_loc, vec3 step, int nsteps, vec3 view_ray) {

						float max_val = -1e6;
						int max_i = 100;
						vec3 loc = start_loc;

						// Enter the raycasting loop. In WebGL 1 the loop index cannot be compared with
						// non-constant expression. So we use a hard-coded max, and an additional condition
						// inside the loop.
						for (int iter=0; iter<MAX_STEPS; iter++) {
								if (iter >= nsteps)
										break;
								// Sample from the 3D texture
								float val = sample1(loc);
								// Apply MIP operation
								if (val > max_val) {
										max_val = val;
										max_i = iter;
								}
								// Advance location deeper into the volume
								loc += step;
						}

						// Refine location, gives crispier images
						vec3 iloc = start_loc + step * (float(max_i) - 0.5);
						vec3 istep = step / float(REFINEMENT_STEPS);
						for (int i=0; i<REFINEMENT_STEPS; i++) {
								max_val = max(max_val, sample1(iloc));
								iloc += istep;
						}

						// Resolve final color. Opacity rises with the value, so empty parts
						// of the volume stay see-through whatever the colormap's low end.
						gl_FragColor = apply_colormap(max_val);
						float range = u_clim[1] - u_clim[0];
						gl_FragColor.a = smoothstep(u_clim[0] + 0.02 * range, u_clim[0] + 0.2 * range, max_val);
				}


				// Volume rendering: every sample adds colour (colormap) and opacity
				// (zero below the threshold, rising above it), blended front to back.
				// No lighting, and the ray stops once the pixel is nearly opaque, so
				// this costs at most what MIP does.
				void cast_volume(vec3 start_loc, vec3 step, int nsteps) {
						vec4 acc = vec4(0.0);	// colour premultiplied by alpha
						vec3 loc = start_loc;
						float range = u_clim[1] - u_clim[0];
						float lo = u_renderthreshold - 0.05 * range;
						float hi = u_renderthreshold + 0.25 * range;
						for (int iter=0; iter<MAX_STEPS; iter++) {
								if (iter >= nsteps || acc.a > 0.95)
										break;
								float val = sample1(loc);
								float a = smoothstep(lo, hi, val) * u_density;
								if (a > 0.0) {
										acc.rgb += (1.0 - acc.a) * a * apply_colormap(val).rgb;
										acc.a += (1.0 - acc.a) * a;
								}
								loc += step;
						}
						// three blends straight (not premultiplied) colour
						gl_FragColor = vec4(acc.rgb / max(acc.a, 1e-4), acc.a);
				}


				void cast_iso(vec3 start_loc, vec3 step, int nsteps, vec3 view_ray) {

						gl_FragColor = vec4(0.0);	// init transparent
						vec4 color3 = vec4(0.0);	// final color
						vec3 dstep = 1.5 / u_size;	// step to sample derivative
						vec3 loc = start_loc;

						float low_threshold = u_renderthreshold - 0.02 * (u_clim[1] - u_clim[0]);
						float max_val = 0.0;	// highest value passed, for the soft silhouette

						// Enter the raycasting loop. In WebGL 1 the loop index cannot be compared with
						// non-constant expression. So we use a hard-coded max, and an additional condition
						// inside the loop.
						for (int iter=0; iter<MAX_STEPS; iter++) {
								if (iter >= nsteps)
										break;

								// Sample from the 3D texture
								float val = sample1(loc);
								max_val = max(max_val, val);

								if (val > low_threshold) {
										// Close to (or past) the surface: walk the last interval, and a
										// little beyond, in smaller steps; then pin the crossing down
										// by bisection.
										vec3 istep = step / float(REFINEMENT_STEPS);
										vec3 lo = loc - step;
										vec3 iloc = lo + istep;
										for (int i=0; i<REFINEMENT_STEPS + 2; i++) {
												if (sample1(iloc) > u_renderthreshold) {
														vec3 hit = refine_crossing(lo, iloc);
														gl_FragColor = add_lighting(sample1(hit), hit, dstep, view_ray);
														return;
												}
												lo = iloc;
												iloc += istep;
										}
								}

								// Advance location deeper into the volume
								loc += step;
						}

						// No hit. A ray that passed just below the threshold is drawn
						// faintly: soft silhouettes instead of jagged ones.
						float edge = 0.02 * (u_clim[1] - u_clim[0]);
						float coverage = smoothstep(u_renderthreshold - edge, u_renderthreshold, max_val);
						if (coverage > 0.0) {
								gl_FragColor = apply_colormap(u_renderthreshold) * (ambient_color + 0.5 * diffuse_color);
								gl_FragColor.a = 0.5 * coverage;
						}
				}


				// Ambient occlusion, cheaply: how filled the space just outside the
				// surface is, from a few samples along out_dir (pointing away from the
				// surface, into the open) at growing distances
				// (3, 6, 12, 24 voxels; nearer ones weigh more). 1 = open, lower = in a crevice.
				float ambient_occlusion(vec3 loc, vec3 out_dir) {
						float occlusion = 0.0;
						float weight = 0.5;
						float dist = 3.0;
						for (int i = 0; i < AO_SAMPLES; i++) {
								float s = sample1(loc + out_dir * dist / u_size);
								occlusion += weight * smoothstep(0.9 * u_renderthreshold, 1.3 * u_renderthreshold, s);
								dist *= 2.0;
								weight *= 0.5;
						}
						return clamp(1.0 - 0.7 * occlusion, 0.0, 1.0);
				}


				vec4 add_lighting(float val, vec3 loc, vec3 step, vec3 view_ray) {
					// View direction
					vec3 V = normalize(view_ray);

					// Central differences with 6 samples (same stencil as before)
					vec3 gx = vec3(step.x, 0.0, 0.0);
					vec3 gy = vec3(0.0, step.y, 0.0);
					vec3 gz = vec3(0.0, 0.0, step.z);

					float sx1 = sample1(loc - gx);
					float sx2 = sample1(loc + gx);
					float sy1 = sample1(loc - gy);
					float sy2 = sample1(loc + gy);
					float sz1 = sample1(loc - gz);
					float sz2 = sample1(loc + gz);

					// Gradient, plus half of a twice as wide one: smoother normals, so
					// less speckle on thin, noisy structures
					vec3 N = vec3(sx1 - sx2, sy1 - sy2, sz1 - sz2);
					N += 0.5 * vec3(
						sample1(loc - 2.0 * gx) - sample1(loc + 2.0 * gx),
						sample1(loc - 2.0 * gy) - sample1(loc + 2.0 * gy),
						sample1(loc - 2.0 * gz) - sample1(loc + 2.0 * gz));
					N = length(N) > 1e-6 ? normalize(N) : -V;

					// Preserve your intensity modulation exactly:
					// val = max( max(val, max(sx1,sx2)), max(max(sy1,sy2), max(sz1,sz2)) )
					float vmax_xy = max(max(sx1, sx2), max(sy1, sy2));
					float vmax_xyz = max(vmax_xy, max(sz1, sz2));
					val = max(val, vmax_xyz);

					// Flip normal so it points toward viewer (correct condition)
					if (dot(N, V) < 0.0) N = -N;

					// Single light equal to your loop i<1
					vec3 L = normalize(view_ray);
					float lambertTerm  = max(dot(N, L), 0.0);
					vec3 H             = normalize(L + V);
					float specularTerm = pow(max(dot(H, N), 0.0), shininess);

					// Classic: tinted Phong with a tight highlight
					vec4 color = apply_colormap(val);
					vec4 final_color =
						color * (ambient_color + diffuse_color * lambertTerm) +
						specular_color * specularTerm;

					// New: neutral light, so colormaps show their real colours, with
					// ambient occlusion in crevices, a soft highlight, and a Fresnel rim
					// light that makes silhouettes glow in the map's own colour
					{
							// N points away from the viewer here (see the flip above): probe
							// the open side, towards the viewer
							float ao = ambient_occlusion(loc, -N);
							float facing = max(dot(N, V), 0.0);
							float rim = pow(1.0 - facing, 3.0);
							float soft_specular = pow(max(dot(H, N), 0.0), 60.0);
							vec3 lit = color.rgb * (0.35 * ao + 0.85 * lambertTerm * mix(1.0, ao, 0.5))
								+ 0.3 * soft_specular * ao
								+ 0.6 * rim * mix(color.rgb, vec3(1.0), 0.3);
							final_color.rgb = mix(final_color.rgb, lit, LIGHTING_MIX);
					}

					final_color.a = color.a;
					return final_color;
				}`

};

export { VolumeRenderShader1 };
