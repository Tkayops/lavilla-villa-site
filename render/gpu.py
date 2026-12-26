"""Switch Cycles to the pod's GPU (OptiX, else CUDA) before rendering. Used as: blender -b lavilla.blend -P gpu.py -a"""
import bpy
prefs = bpy.context.preferences.addons['cycles'].preferences
for kind in ('OPTIX', 'CUDA'):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
        gpus = [d for d in prefs.devices if d.type == kind]
        if gpus:
            for d in prefs.devices: d.use = d.type == kind
            print('GPU render on', kind, [d.name for d in gpus]); break
    except TypeError:
        pass
bpy.context.scene.cycles.device = 'GPU'
cy = bpy.context.scene.cycles
try:
    cy.denoiser = 'OPTIX'                 # GPU denoiser: OIDN on the CPU dominated 4K frame times
    cy.denoising_use_gpu = True
except (TypeError, AttributeError):
    pass
cy.use_auto_tile = True; cy.tile_size = 4096   # one tile per 4K frame
print('denoiser', cy.denoiser, 'tile', cy.tile_size)
