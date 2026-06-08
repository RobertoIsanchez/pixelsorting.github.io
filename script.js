const canvas = document.getElementById('glCanvas');
const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
const video = document.getElementById('sourceVideo');
const img = document.getElementById('sourceImage');
const statusText = document.getElementById('status');
const frameDisplay = document.getElementById('frameInfoDisplay');

let isVideo = false;
let animationId;
let mediaRecorder;
let recordedChunks = [];
let videoFps = 30; 
let totalFrames = 0;

// --- 1. SHADERS GLSL ---
const vertexShaderSource = `
    attribute vec2 a_position;
    attribute vec2 a_texCoord;
    varying vec2 vTexCoord;
    void main() {
        gl_Position = vec4(a_position, 0.0, 1.0);
        vTexCoord = vec2(a_texCoord.x, 1.0 - a_texCoord.y); 
    }
`;

const fragmentShaderSource = `
    precision mediump float;
    varying vec2 vTexCoord;
    uniform sampler2D u_image;
    
    uniform float u_threshold; 
    uniform float u_minTear; 
    uniform float u_maxTear; 
    uniform float u_chroma;
    uniform float u_transition; 
    uniform float u_time;
    uniform float u_angle;      
    uniform float u_thickness;  
    uniform int u_animated;  

    float random(vec2 st) {
        return fract(sin(dot(st.xy, vec2(12.9898,78.233))) * 43758.5453123);
    }

    void main() {
        vec2 uv = vTexCoord;
        vec4 baseColor = texture2D(u_image, uv);
        float luma = dot(baseColor.rgb, vec3(0.299, 0.587, 0.114));
        
        vec2 sortedUV = uv;
        
        // Vectores direccionales para el ángulo
        vec2 dir = vec2(cos(u_angle), sin(u_angle));
        vec2 perp = vec2(-dir.y, dir.x); 
        
        // El uso de >= permite que si u_threshold es 0, toda la imagen sea afectada
        if (luma >= u_threshold) {
            float ortho = dot(uv, perp);
            float thicknessGrp = floor(ortho * u_thickness) / u_thickness; 
            
            float timeVar = (u_animated == 1) ? u_time : 0.0;
            
            float noiseVal = random(vec2(thicknessGrp, timeVar));
            float tearAmount = mix(u_minTear, u_maxTear, noiseVal) * u_transition;
            
            sortedUV -= dir * tearAmount;
            sortedUV = fract(sortedUV); 
        }

        float offset = (u_chroma / 1000.0) * u_transition; 
        
        float r = texture2D(u_image, fract(sortedUV - dir * offset)).r;
        float g = texture2D(u_image, sortedUV).g;
        float b = texture2D(u_image, fract(sortedUV + dir * offset)).b;
        
        gl_FragColor = vec4(r, g, b, 1.0);
    }
`;

// --- 2. COMPILACIÓN E INICIALIZACIÓN WEBGL ---
function compileShader(gl, source, type) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error("Shader error:", gl.getShaderInfoLog(shader));
        return null;
    }
    return shader;
}

const program = gl.createProgram();
gl.attachShader(program, compileShader(gl, vertexShaderSource, gl.VERTEX_SHADER));
gl.attachShader(program, compileShader(gl, fragmentShaderSource, gl.FRAGMENT_SHADER));
gl.linkProgram(program);
gl.useProgram(program);

const positionBuffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]), gl.STATIC_DRAW);
const posLoc = gl.getAttribLocation(program, "a_position");
gl.enableVertexAttribArray(posLoc);
gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

const texCoordBuffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, texCoordBuffer);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0,0, 1,0, 0,1, 0,1, 1,0, 1,1]), gl.STATIC_DRAW);
const texLoc = gl.getAttribLocation(program, "a_texCoord");
gl.enableVertexAttribArray(texLoc);
gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 0, 0);

const texture = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, texture);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

const uniforms = {
    threshold: gl.getUniformLocation(program, "u_threshold"),
    minTear: gl.getUniformLocation(program, "u_minTear"),
    maxTear: gl.getUniformLocation(program, "u_maxTear"),
    chroma: gl.getUniformLocation(program, "u_chroma"),
    transition: gl.getUniformLocation(program, "u_transition"),
    time: gl.getUniformLocation(program, "u_time"),
    angle: gl.getUniformLocation(program, "u_angle"),
    thickness: gl.getUniformLocation(program, "u_thickness"),
    animated: gl.getUniformLocation(program, "u_animated")
};

// --- 3. CONTROLES DE INTERFAZ ---
const easings = {
    linear: t => t, easeIn: t => t * t, easeOut: t => t * (2 - t), smooth: t => t * t * (3 - 2 * t)
};

const ui = {
    dir: document.getElementById('direction'), 
    angleContainer: document.getElementById('angleControl'),
    angle: document.getElementById('angle'), 
    thick: document.getElementById('thickness'),
    speed: document.getElementById('speed'), 
    chroma: document.getElementById('chroma'),
    threshold: document.getElementById('threshold')
};

ui.dir.addEventListener('change', () => {
    ui.angleContainer.style.display = ui.dir.value === 'custom' ? 'block' : 'none';
});

function updateLabels() {
    document.getElementById('valThreshold').innerText = (ui.threshold.value / 100).toFixed(2);
    document.getElementById('valAngle').innerText = ui.angle.value + "°";
    document.getElementById('valThick').innerText = ui.thick.value;
    document.getElementById('valSpeed').innerText = ui.speed.value + "%";
    document.getElementById('valChroma').innerText = ui.chroma.value;
}
['threshold', 'angle', 'thickness', 'speed', 'chroma'].forEach(id => document.getElementById(id).addEventListener('input', updateLabels));

// Reproductor
document.getElementById('btnPlay').addEventListener('click', () => { if(isVideo) video.play(); statusText.innerText = "Reproduciendo"; });
document.getElementById('btnPause').addEventListener('click', () => { if(isVideo) video.pause(); statusText.innerText = "Pausado"; });
document.getElementById('btnStop').addEventListener('click', () => { 
    if(isVideo) { video.pause(); video.currentTime = parseFloat(document.getElementById('playStart').value) / videoFps; }
    statusText.innerText = "Detenido"; 
});

// --- 4. RENDER LOOP EN TIEMPO REAL ---
let isExporting = false; 

function renderLoop(timeStamp) {
    let currentFrame = 0;

    if (isVideo && video.readyState >= 2) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        currentFrame = video.currentTime * videoFps;
        
        frameDisplay.innerText = `Frame Actual: ${Math.floor(currentFrame)} | Total: ${totalFrames}`;

        // Lógica de bucle de reproducción de UI (se ignora al renderizar)
        if (!isExporting) {
            const pStart = parseFloat(document.getElementById('playStart').value);
            const pEnd = parseFloat(document.getElementById('playEnd').value);
            if (currentFrame > pEnd) {
                video.currentTime = pStart / videoFps;
            }
        }
    }

    let transitionProgress = 1.0;
    if (isVideo) {
        const startAnim = parseFloat(document.getElementById('frameStart').value);
        const endAnim = parseFloat(document.getElementById('frameEnd').value);
        const preset = document.getElementById('easePreset').value;

        if (currentFrame < startAnim) {
            transitionProgress = 0.0;
        } else if (currentFrame >= startAnim && currentFrame <= endAnim) {
            let rawProgress = (currentFrame - startAnim) / (endAnim - startAnim);
            transitionProgress = easings[preset](rawProgress);
        }
    }

    let angleRad = 0;
    if (ui.dir.value === 'custom') {
        angleRad = parseFloat(ui.angle.value) * (Math.PI / 180.0);
    } else {
        angleRad = parseFloat(ui.dir.value) * (Math.PI / 180.0);
    }

    // Adaptar slider de grosor a resolución de WebGL
    let thicknessVal = 1500.0 / parseFloat(ui.thick.value);
    let speedMult = parseFloat(ui.speed.value) / 100.0;
    
    // Capturar valor del threshold
    let thresholdVal = parseFloat(ui.threshold.value) / 100.0;

    // Enviar a la Tarjeta Gráfica
    gl.uniform1f(uniforms.threshold, thresholdVal); 
    gl.uniform1f(uniforms.minTear, document.getElementById('minTear').value / 100.0);
    gl.uniform1f(uniforms.maxTear, document.getElementById('maxTear').value / 100.0);
    gl.uniform1f(uniforms.chroma, document.getElementById('chroma').value);
    gl.uniform1f(uniforms.transition, transitionProgress);
    gl.uniform1f(uniforms.time, timeStamp * 0.005 * speedMult); 
    gl.uniform1f(uniforms.angle, angleRad);
    gl.uniform1f(uniforms.thickness, thicknessVal);
    gl.uniform1i(uniforms.animated, document.getElementById('animated').checked ? 1 : 0);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    animationId = requestAnimationFrame(renderLoop);
}

// --- CARGA DE ARCHIVOS ---
document.getElementById('mediaUpload').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    cancelAnimationFrame(animationId);

    if (file.type.startsWith('video/')) {
        isVideo = true;
        video.src = url;
        video.onloadedmetadata = () => {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            gl.viewport(0, 0, canvas.width, canvas.height);
            
            totalFrames = Math.floor(video.duration * videoFps);
            document.getElementById('playEnd').value = totalFrames;
            document.getElementById('frameEnd').value = totalFrames;

            statusText.innerText = "Video listo.";
            requestAnimationFrame(renderLoop);
        };
    } else {
        isVideo = false;
        img.src = url;
        img.onload = () => {
            canvas.width = img.width; canvas.height = img.height;
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
            statusText.innerText = "Imagen cargada.";
            document.getElementById('frameInfoDisplay').innerText = `Imagen estática`;
            requestAnimationFrame(renderLoop);
        };
    }
});

// --- EXPORTACIÓN ESTABLE ---
document.getElementById('downloadBtn').addEventListener('click', () => {
    if (!isVideo && img.src) {
        const link = document.createElement('a'); 
        link.download = 'sorting_export.png'; 
        link.href = canvas.toDataURL(); 
        link.click();
    } else if (isVideo) {
        isExporting = true; 
        recordedChunks = [];
        const stream = canvas.captureStream(videoFps);
        
        let options = { mimeType: 'video/webm' }; 
        if (MediaRecorder.isTypeSupported('video/webm; codecs=vp8')) {
            options = { mimeType: 'video/webm; codecs=vp8' }; 
        }
        
        mediaRecorder = new MediaRecorder(stream, options);
        
        mediaRecorder.ondataavailable = e => { 
            if (e.data.size > 0) recordedChunks.push(e.data); 
        };

        mediaRecorder.onstop = () => {
            const blob = new Blob(recordedChunks, { type: 'video/webm' });
            const a = document.createElement('a'); 
            a.href = URL.createObjectURL(blob);
            a.download = 'pixel_sorting_export.webm'; 
            a.click(); 
            statusText.innerText = "Exportado con éxito.";
            isExporting = false; 
        };

        video.currentTime = 0; 
        video.play(); 
        
        // El parámetro (500) le indica a Chrome que libere memoria cada medio segundo
        mediaRecorder.start(500); 
        statusText.innerText = "Grabando... (Renderizando video completo)";
        
        video.onended = () => { 
            mediaRecorder.stop(); 
            video.onended = null; 
        };
    }
});