"""Poly Haven(CC0) 텍스처를 assets/build/polyhaven 에 받아 둔다. 저장소에는 넣지 않고 필요할 때 다시 받는다"""
import os
import subprocess
import numpy as np
from PIL import Image

HOME = os.path.join(os.path.dirname(__file__), '..', 'build', 'polyhaven')


def get(name, kind='diff', size='1k'):
    """kind: diff 색, nor_gl 노멀, arm 그늘/거칠기/금속. 0..1 배열로 돌려준다"""
    os.makedirs(HOME, exist_ok=True)
    file = f'{name}_{kind}_{size}.jpg'
    path = os.path.join(HOME, file)
    if not os.path.exists(path):
        url = f'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/{size}/{name}/{file}'
        subprocess.run(['curl', '-sSf', '-m', '60', '-o', path, url], check=True)
    return np.asarray(Image.open(path).convert('RGB'), np.float32) / 255
