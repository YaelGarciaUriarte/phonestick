import { ContactShadows, Environment, Grid, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useLoader } from "@react-three/fiber";
import { Activity, Crosshair, Gamepad2, RotateCcw } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Box3, Euler, Quaternion, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import "./styles.css";

const WS_SCHEME = window.location.protocol === "https:" ? "wss" : "ws";
const API_HOST = import.meta.env.VITE_API_HOST || window.location.host;
const NEUTRAL_POSE = {
  quaternion: { x: 0, y: 0, z: 0, w: 1 },
  position: { x: 0, y: 0, z: 0 },
};
const DEFAULT_MODEL_ALIGNMENT = { x: 0, y: 0, z: 0 };
const DEVICE_SCREEN_CORRECTION = new Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));

function websocketUrl(room) {
  return `${WS_SCHEME}://${API_HOST}/ws/joystick/${room}/`;
}

function createRoom() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatHeatmapValue(value) {
  if (value == null || !Number.isFinite(value)) {
    return "—";
  }

  return value.toFixed(12).replace(/\.?0+$/, "");
}

function degreesToRadians(value) {
  return (value * Math.PI) / 180;
}

function readMotion(message) {
  const motion = {
    alpha: Number(message.alpha || 0),
    beta: Number(message.beta || 0),
    gamma: Number(message.gamma || 0),
  };

  const quaternion = quaternionFromDeviceOrientation(motion);
  motion.quaternion = {
    x: quaternion.x,
    y: quaternion.y,
    z: quaternion.z,
    w: quaternion.w,
  };

  return motion;
}

function quaternionFromDeviceOrientation(motion) {
  return new Quaternion()
    .setFromEuler(
      new Euler(
        degreesToRadians(motion.beta),
        degreesToRadians(motion.alpha),
        -degreesToRadians(motion.gamma),
        "YXZ"
      )
    )
    .multiply(DEVICE_SCREEN_CORRECTION)
    .normalize();
}

function poseFromCalibratedMotion(motion, calibration) {
  const current = new Quaternion(motion.quaternion.x, motion.quaternion.y, motion.quaternion.z, motion.quaternion.w);
  const origin = new Quaternion(
    calibration.quaternion.x,
    calibration.quaternion.y,
    calibration.quaternion.z,
    calibration.quaternion.w
  );
  const relative = current.multiply(origin.invert()).normalize();

  return {
    quaternion: {
      x: relative.x,
      y: relative.y,
      z: relative.z,
      w: relative.w,
    },
    position: NEUTRAL_POSE.position,
  };
}

async function readPermission(name) {
  if (!navigator.permissions?.query) {
    return "sin api";
  }

  try {
    const result = await navigator.permissions.query({ name });
    return result.state;
  } catch (_error) {
    return "no soportado";
  }
}

function useJoystickSocket(room, onMessage) {
  const [status, setStatus] = useState("connecting");
  const socketRef = useRef(null);
  const onMessageRef = useRef(onMessage);

  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    setStatus("connecting");
    const socket = new WebSocket(websocketUrl(room));
    socketRef.current = socket;

    socket.onopen = () => setStatus("connected");
    socket.onclose = () => setStatus("closed");
    socket.onerror = () => setStatus("error");
    socket.onmessage = (event) => {
      try {
        onMessageRef.current(JSON.parse(event.data));
      } catch (_error) {
        setStatus("error");
      }
    };

    return () => socket.close();
  }, [room]);

  const send = useCallback((payload) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }, []);

  return { status, send };
}

function ProceduralProbe() {
  return (
    <group rotation={[0, 0, 0]}>
      <mesh castShadow position={[0, 0.72, 0]}>
        <boxGeometry args={[0.92, 1.25, 0.62, 14, 18, 10]} />
        <meshStandardMaterial color="#d9e2e7" metalness={0.18} roughness={0.34} wireframe />
      </mesh>
      <mesh castShadow position={[0, -0.12, 0]}>
        <cylinderGeometry args={[0.54, 0.76, 0.72, 36, 8]} />
        <meshStandardMaterial color="#f2f5f6" metalness={0.08} roughness={0.4} wireframe />
      </mesh>
      <mesh castShadow position={[0, -0.58, 0]}>
        <cylinderGeometry args={[0.7, 0.82, 0.22, 40, 5]} />
        <meshStandardMaterial color="#9bd4df" metalness={0.05} roughness={0.28} wireframe />
      </mesh>
      <mesh position={[0, -0.71, 0]}>
        <boxGeometry args={[1.15, 0.035, 0.78, 18, 2, 12]} />
        <meshStandardMaterial color="#37a6ba" metalness={0.08} roughness={0.22} />
      </mesh>
    </group>
  );
}

function StlProbe({ modelPath, centered = true }) {
  
  const loadedGeometry = useLoader(STLLoader, modelPath);

  const geometry = useMemo(() => {
    const clonedGeometry = loadedGeometry.clone();

    if (centered) {
      clonedGeometry.center();
    }

    return clonedGeometry;
  }, [loadedGeometry, centered]);

  return (
    <mesh geometry={geometry} castShadow /*rotation={[0, 0, 0]}*/ scale={0.022}>
      <meshStandardMaterial color="#B2FFFF" metalness={0.08} roughness={0.42} />
    </mesh>
  );
}

function HeatmapProbe({ modelPath, onHeatmapSelect, onHeatmapRange, centered = true, isSelected = true}) {
  const gltf = useLoader(GLTFLoader, modelPath);
  const [heatmapData, setHeatmapData] = useState(null);
  const [selectedPoint, setSelectedPoint] = useState(null);

  useEffect(() => {
    setSelectedPoint(null);
  }, [modelPath]);

  useEffect(() => {
    if (!isSelected) {
      setSelectedPoint(null);
    }
  }, [isSelected]);

  useEffect(() => {
    const controller = new AbortController();
    const jsonPath = modelPath.replace(".glb", ".json");

    setHeatmapData(null);
    onHeatmapRange?.(null);

    fetch(jsonPath, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) {
          throw new Error("No se pudo cargar el JSON");
        }
        return response.json();
      })
      .then((data) => {
        if (controller.signal.aborted) return;

        if (
          !Array.isArray(data.values) ||
          !Number.isFinite(data.minimum) ||
          !Number.isFinite(data.maximum)
        ) {
          throw new Error("Datos del mapa de calor inválidos");
        }

        setHeatmapData(data);

        onHeatmapRange?.({
          minimum: data.minimum,
          maximum: data.maximum,
        });
      })
      .catch((error) => {
        if (error.name === "AbortError" || controller.signal.aborted) {
          return;
        }

        console.error("Error al cargar valores:", error);
        setHeatmapData(null);
        onHeatmapRange?.(null);
      });

    return () => {
      controller.abort();
    };
  }, [modelPath, onHeatmapRange]);


  const scene = useMemo(() => {
  const clonedScene = gltf.scene.clone(true);

  // Centrar únicamente en la visualización individual
  if (centered) {
    const box = new Box3().setFromObject(clonedScene);
    const center = new Vector3();
    box.getCenter(center);
    clonedScene.position.sub(center);
  }

  clonedScene.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.material = object.material.clone();
      object.material.vertexColors = true;
      object.material.color.set("#ffffff");
      object.material.needsUpdate = true;
    }
  });

  return clonedScene;
  }, [gltf, centered]);
    
  const handleHeatmapClick = (event) => {
    event.stopPropagation();

    if (!heatmapData) return;

    const geometry = event.object.geometry;
    const faceIndex = event.faceIndex;

    if (!geometry || faceIndex == null) return;

    const index = geometry.index;

    const a = index ? index.getX(faceIndex * 3) : faceIndex * 3;
    const b = index ? index.getX(faceIndex * 3 + 1) : faceIndex * 3 + 1;
    const c = index ? index.getX(faceIndex * 3 + 2) : faceIndex * 3 + 2;

    const valueA = heatmapData.values[a];
    const valueB = heatmapData.values[b];
    const valueC = heatmapData.values[c];

    if (![valueA, valueB, valueC].every(Number.isFinite)) {
      console.error("Valores de oclusión inválidos");
      return;
    }

    const averageValue = (valueA + valueB + valueC) / 3;

    onHeatmapSelect?.(averageValue, {
      minimum: heatmapData.minimum,
      maximum: heatmapData.maximum,
    });

    const localPoint = scene.worldToLocal(
      event.point.clone()
    );

    setSelectedPoint(localPoint.toArray());

  };
  
  
  return (
    <group scale={0.022}>
      <primitive
        object={scene}
        onClick={handleHeatmapClick}
      >
        
      {isSelected && selectedPoint && (
        <group position={selectedPoint}>
          {/* Borde negro */}
          <mesh
            renderOrder={10}
            raycast={() => null}
          >
            <sphereGeometry args={[1.0, 24, 24]} />
            <meshBasicMaterial
              color="#111111"
              depthTest={true}
              depthWrite={false}
            />
          </mesh>

          {/* Centro blanco */}
          <mesh
            renderOrder={11}
            raycast={() => null}
          >
            <sphereGeometry args={[0.7, 24, 24]} />
            <meshBasicMaterial
              color="#ffffff"
              depthTest={true}
              depthWrite={false}
            />
          </mesh>
        </group>
      )}

      </primitive>
    </group>
  );


}


//Funcion para centrar todo el conjunto de estructuras en modo multiple
function MultipleStructures({paths, showHeatmap = false, verifiedHeatmapPaths = [], onMultipleHeatmapSelect, selectedHeatmapStructure}) {
  const group = useRef(null);
  useEffect(() => {
    if (!group.current) return;
    // Restablecer la posición antes de calcular el nuevo centro
    group.current.position.set(0, 0, 0);
    group.current.updateWorldMatrix(true, true);
    // Calcular el bounding box de todas las estructuras
    const box = new Box3().setFromObject(group.current);
    if (box.isEmpty()) return;
    // Obtener el centro del conjunto
    const center = new Vector3();
    box.getCenter(center);
    // Centrar todas las estructuras como un único conjunto
    group.current.position.set(
      -center.x,
      -center.y,
      -center.z
    );
  }, [paths, showHeatmap, verifiedHeatmapPaths]);
  return (
  <group ref={group}>
    {paths.map((path) => {
      const useHeatmap =
        showHeatmap && verifiedHeatmapPaths.includes(path);

      return useHeatmap ? (
        <HeatmapProbe
          key={path}
          modelPath={path.replace(".stl", "_heatmap.glb")}
          centered={false}
          onHeatmapSelect={(value, range) =>
            onMultipleHeatmapSelect?.(path, value, range)
          }
          isSelected={selectedHeatmapStructure === path}
        />
      ) : (
        <StlProbe
          key={path}
          modelPath={path}
          centered={false}
        />
      );
    })}
  </group>
  );
}

function Probe({pose,hasStl,modelAlignment,modelPath,visualizationMode,selectedStructures,showHeatmap, onHeatmapSelect, onHeatmapRange, verifiedHeatmapPaths = [], onMultipleHeatmapSelect, selectedHeatmapStructure}) {
  const group = useRef(null);
  const targetQuaternion = useRef(new Quaternion());

  useFrame((_state, delta) => {
    if (!group.current) return;
    targetQuaternion.current.set(pose.quaternion.x, pose.quaternion.y, pose.quaternion.z, pose.quaternion.w);
    group.current.quaternion.slerp(targetQuaternion.current, Math.min(1, delta * 9));
    group.current.position.x = 0;
    group.current.position.y = 0;
    group.current.position.z = 0;
  });

  return (
    <group ref={group}>
      <group rotation={[modelAlignment.x, modelAlignment.y, modelAlignment.z]}>
        <Suspense fallback={<ProceduralProbe />}>
        {visualizationMode === "individual" ? (
          hasStl && modelPath ? (
            showHeatmap ? (
              <HeatmapProbe
              modelPath={modelPath.replace(".stl", "_heatmap.glb")} 
              onHeatmapSelect={onHeatmapSelect}
              onHeatmapRange={onHeatmapRange}/>
            ) : (
              <StlProbe modelPath={modelPath} centered={true} />
            )
          ) : (
            <ProceduralProbe />
          )
        ) : selectedStructures.length > 0 ? (
          <MultipleStructures paths={selectedStructures} showHeatmap={showHeatmap} verifiedHeatmapPaths={verifiedHeatmapPaths} onMultipleHeatmapSelect={onMultipleHeatmapSelect} selectedHeatmapStructure={selectedHeatmapStructure}/>
        ) : null}
      </Suspense>
      </group>
    </group>
  );
}

function ReferenceAnchors() {
  return (
    <group>
      <mesh position={[0, -1.0, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.86, 0.014, 12, 96]} />
        <meshStandardMaterial color="#193438" roughness={0.45} />
      </mesh>
      <mesh position={[0, -0.995, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.13, 0.18, 40]} />
        <meshStandardMaterial color="#193438" roughness={0.45} />
      </mesh>
      <mesh position={[1.28, -0.99, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.13, 36]} />
        <meshStandardMaterial color="#2563eb" roughness={0.35} />
      </mesh>
    </group>
  );
}

function Scene({pose,hasStl,modelAlignment,modelPath,visualizationMode,selectedStructures,showHeatmap,hasHeatmap,onHeatmapSelect, onHeatmapRange, verifiedHeatmapPaths = [], onMultipleHeatmapSelect, selectedHeatmapStructure}) {
  return (
    <Canvas camera={{ position: [0, 0, 3], fov: 44 }} shadows>
      <color attach="background" args={["#eef3f4"]} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[4, 5, 3]} intensity={1.8} castShadow />
      <ReferenceAnchors />
      <Probe
        pose={pose}
        hasStl={hasStl}
        modelAlignment={modelAlignment}
        modelPath={modelPath}
        visualizationMode={visualizationMode}
        selectedStructures={selectedStructures}
        showHeatmap={
          visualizationMode === "individual"
            ? showHeatmap && hasHeatmap
            : showHeatmap
        }
        onHeatmapSelect={onHeatmapSelect}
        onHeatmapRange={onHeatmapRange}
        verifiedHeatmapPaths={verifiedHeatmapPaths}
        onMultipleHeatmapSelect={onMultipleHeatmapSelect}
        selectedHeatmapStructure={selectedHeatmapStructure}
      />
      <Grid args={[7, 7]} position={[0, -1.05, 0]} cellColor="#b9c9ce" sectionColor="#6f8f99" fadeDistance={14} />
      <ContactShadows position={[0, -1.02, 0]} opacity={0.28} blur={2.4} />
      <Environment preset="city" />
      <OrbitControls makeDefault enablePan={false} minDistance={2.4} maxDistance={8} target={[0, -0.2, 0]} />
    </Canvas>
  );
}

function DesktopApp() {
  const [room, setRoom] = useState(createRoom);
  const [pose, setPose] = useState(NEUTRAL_POSE);
  const [lastMotionAt, setLastMotionAt] = useState(null);
  const [latestMotion, setLatestMotion] = useState(null);
  const [calibration, setCalibration] = useState(null);
  const [calibratedAt, setCalibratedAt] = useState(null);
  const [modelAlignment] = useState(DEFAULT_MODEL_ALIGNMENT);
  const [hasStl, setHasStl] = useState(false);

  const [modelPath, setModelPath] = useState("");
  const [structures, setStructures] = useState([]);
  const [selectedPatient, setSelectedPatient] = useState("");
  const [visualizationMode, setVisualizationMode] = useState("individual");
  const [selectedStructures, setSelectedStructures] = useState([]); //estructuras modo multiple
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [showHeatmapInfo, setShowHeatmapInfo] = useState(false);
  const [selectedHeatmapValue, setSelectedHeatmapValue] = useState(null);
  const [selectedHeatmapStructure, setSelectedHeatmapStructure] = useState(null);
  const [verifiedHeatmapPath, setVerifiedHeatmapPath] = useState("");
  const hasHeatmap = verifiedHeatmapPath === modelPath && !!modelPath;
  const [heatmapRange, setHeatmapRange] = useState(null);

  const [verifiedHeatmapPaths, setVerifiedHeatmapPaths] = useState([]);
  const hasMultipleHeatmaps = selectedStructures.some(
    (path) => verifiedHeatmapPaths.includes(path)
  );
  const canShowHeatmap =
    visualizationMode === "individual"
      ? hasHeatmap
      : hasMultipleHeatmaps;

  const phoneUrl = `${window.location.origin}/controller/${room}`;

  const patients = [
    ...new Set(
      structures.map((structure) => structure.split("_")[0])
    ),
  ].sort((a, b) => a.localeCompare(b));

  const getPatientStructures = (structuresList, patient) => {
    return structuresList
      .filter((structure) => structure.startsWith(`${patient}_`))
      .sort((a, b) => {
        const structureA = a.split("_").slice(2).join("_");
        const structureB = b.split("_").slice(2).join("_");

        return structureA.localeCompare(structureB);
      });
  };

  const patientStructures = getPatientStructures(
    structures,
    selectedPatient
  );

  const loadStructures = () => {
    fetch("/api/structures/")
      .then((response) => response.json())
      .then((data) => {
        const newStructures = data.structures;
        setStructures(newStructures);

        if (newStructures.length === 0) {
          setSelectedPatient("");
          setModelPath("");
          return;
        }

        const sortedPatients = [
          ...new Set(
            newStructures.map((structure) => structure.split("_")[0])
          ),
        ].sort((a, b) => a.localeCompare(b));

        // Si el paciente actual sigue existiendo, lo mantenemos.
        // Si no, seleccionamos el primero.
        const patientToSelect = sortedPatients.includes(selectedPatient)
          ? selectedPatient
          : sortedPatients[0];

        const availableStructures = getPatientStructures(
          newStructures,
          patientToSelect
        );

        // Si el STL que estamos viendo sigue existiendo
        // y pertenece al paciente seleccionado, lo mantenemos.
        const currentStructure = modelPath.replace("/shared/", "");

        const structureToSelect = availableStructures.includes(currentStructure)
          ? currentStructure
          : availableStructures[0];

        setSelectedPatient(patientToSelect);
        setModelPath(`/shared/${structureToSelect}`);
      })
      .catch((error) =>
        console.error("Error al obtener estructuras:", error)
      );
  };

  const handleMultipleHeatmapSelect = (path, value, range) => {
    setSelectedHeatmapStructure(path);
    setSelectedHeatmapValue(value);
    setHeatmapRange(range);
  };

  const handleStructureToggle = (path) => {
    setSelectedStructures((current) => {
      if (current.includes(path)) {
        return current.filter((structure) => structure !== path);
      }

      return [...current, path];
    });
  };

  const handlePatientChange = (event) => {
    const patient = event.target.value;

    setSelectedPatient(patient);
    setSelectedStructures([]);

    const patientStructures = getPatientStructures(
      structures,
      patient
    );

    if (patientStructures.length > 0) {
      setModelPath(`/shared/${patientStructures[0]}`);
    } else {
      setModelPath("");
    }
  };

  useEffect(() => {
    loadStructures();
  }, []);

  // Limpiar el valor seleccionado cuando cambia la visualización
  useEffect(() => {
    setSelectedHeatmapValue(null);
    setSelectedHeatmapStructure(null);
    setHeatmapRange(null);
  }, [modelPath, selectedPatient, visualizationMode, showHeatmap]);

  useEffect(() => {
  if (
    visualizationMode === "multiple" &&
    selectedHeatmapStructure &&
    !selectedStructures.includes(selectedHeatmapStructure)
  ) {
    setSelectedHeatmapStructure(null);
    setSelectedHeatmapValue(null);
    setHeatmapRange(null);
  }
}, [selectedStructures, selectedHeatmapStructure, visualizationMode]);

  useEffect(() => {
  if (!modelPath) {
    setHasStl(false);
    return;
  }

    fetch(modelPath, { method: "HEAD" })
      .then((response) => setHasStl(response.ok))
      .catch(() => setHasStl(false));
  }, [modelPath]);

  // Comprobar si existe el mapa de calor GLB
  useEffect(() => {
    if (visualizationMode !== "individual") return;
    let cancelled = false;
    setVerifiedHeatmapPath("");
    if (!modelPath) {
      setShowHeatmap(false);
      return;
    }
    const heatmapPath = modelPath.replace(".stl", "_heatmap.glb");
    fetch(heatmapPath, { method: "HEAD" })
      .then((response) => {
        const contentType = response.headers.get("content-type") || "";
        const isValidGLB =
          response.ok &&
          !contentType.includes("text/html") &&
          (
            contentType.includes("model/gltf-binary") ||
            contentType.includes("application/octet-stream")
          );
        if (!cancelled) {
          setVerifiedHeatmapPath(isValidGLB ? modelPath : "");
          if (!isValidGLB) {
            setShowHeatmap(false);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVerifiedHeatmapPath("");
          setShowHeatmap(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [modelPath, visualizationMode]);

  // Comprobar los mapas de calor disponibles en modo múltiple
  useEffect(() => {
    let cancelled = false;
    setVerifiedHeatmapPaths([]);
    if (visualizationMode !== "multiple") return;
    if (selectedStructures.length === 0) {
      setShowHeatmap(false);
      return;
    }
    const verifyHeatmaps = async () => {
      const results = await Promise.all(
        selectedStructures.map(async (path) => {
          const heatmapPath = path.replace(".stl", "_heatmap.glb");
          try {
            const response = await fetch(heatmapPath, {
              method: "HEAD",
            });
            const contentType =
              response.headers.get("content-type") || "";
            const isValidGLB =
              response.ok &&
              !contentType.includes("text/html") &&
              (
                contentType.includes("model/gltf-binary") ||
                contentType.includes("application/octet-stream")
              );
            return isValidGLB ? path : null;
          } catch {
            return null;
          }
        })
      );

      if (!cancelled) {
        const validPaths = results.filter((path) => path !== null);

        setVerifiedHeatmapPaths(validPaths);

        if (validPaths.length === 0) {
          setShowHeatmap(false);
        }
      }
    };

    verifyHeatmaps();

    return () => {
      cancelled = true;
    };
  }, [selectedStructures, visualizationMode]);

  const handleMessage = useCallback(
    (message) => {
      if (message.type !== "motion") return;

      const motion = readMotion(message);
      setLatestMotion(motion);
      setLastMotionAt(new Date());

      if (calibration) {
        setPose(poseFromCalibratedMotion(motion, calibration));
      }
    },
    [calibration]
  );

  const { status } = useJoystickSocket(room, handleMessage);
  const calibrate = () => {
    if (!latestMotion) return;

    setCalibration(latestMotion);
    setCalibratedAt(new Date());
    setPose(NEUTRAL_POSE);
  };
  const changeRoom = () => {
    setRoom(createRoom());
    setCalibration(null);
    setCalibratedAt(null);
    setLatestMotion(null);
    setLastMotionAt(null);
    setPose(NEUTRAL_POSE);
  };
  return (
    <main className="shell">
      <section className="viewer">
        <Scene
          pose={pose}
          hasStl={hasStl}
          modelAlignment={modelAlignment}
          modelPath={modelPath}
          visualizationMode={visualizationMode}
          selectedStructures={selectedStructures}
          showHeatmap={showHeatmap}
          hasHeatmap={hasHeatmap}
          onHeatmapSelect={setSelectedHeatmapValue}
          onHeatmapRange={setHeatmapRange}
          verifiedHeatmapPaths={verifiedHeatmapPaths}
          onMultipleHeatmapSelect={handleMultipleHeatmapSelect}
          selectedHeatmapStructure={selectedHeatmapStructure}
        />
      </section>
      <aside className="panel">
        <div className="brand">
          <Activity size={22} />
          <div>
            <h1>Ultrasound Joystick</h1>
            <p>Vista 3D del transductor</p>
          </div>
        </div>
        <div className="structure-controls">
        <div className="structure-field">
          <label htmlFor="patient-select">Paciente</label>

          <select
            id="patient-select"
            value={selectedPatient}
            onChange={handlePatientChange}
            disabled={patients.length === 0}
          >
            {patients.length === 0 ? (
              <option value="">No hay pacientes disponibles</option>
            ) : (
              patients.map((patient) => (
                <option key={patient} value={patient}>
                  {patient}
                </option>
              ))
            )}
          </select>
        </div>
        <div className="structure-field">
        <label>Modo de visualización</label>

        <div className="mode-toggle">
          <span className={visualizationMode === "individual" ? "active-mode" : ""}>
            Individual
          </span>

          <button
            type="button"
            className={`toggle-switch ${
              visualizationMode === "multiple" ? "multiple" : ""
            }`}
            onClick={() => {
              const nextMode =
                visualizationMode === "individual" ? "multiple" : "individual";
              setVisualizationMode(nextMode);
            }}
            aria-label="Cambiar modo de visualización"
          >
            <span className="toggle-thumb" />
          </button>

          <span className={visualizationMode === "multiple" ? "active-mode" : ""}>
            Múltiple
          </span>
        </div>
        <div className="structure-field">
        <label>Mapa de calor</label>

        <div className="mode-toggle">
          <span className={!showHeatmap ? "active-mode" : ""}>
            Desactivado
          </span>

          <button
            type="button"
            className={`toggle-switch ${showHeatmap ? "multiple" : ""}`}
            onClick={() => setShowHeatmap((current) => canShowHeatmap && !current)}
            disabled={!canShowHeatmap}
            aria-label="Activar o desactivar mapa de calor"
            aria-pressed={showHeatmap}
          >
            <span className="toggle-thumb" />
          </button>

          <span className={showHeatmap ? "active-mode" : ""}>
            Activado
          </span>
        </div>
        {/* Mensajes informativos del mapa de calor */}
        {visualizationMode === "multiple" &&
          selectedStructures.length === 0 && (
            <p className="heatmap-info">
              Seleccioná al menos una estructura para visualizar
              su mapa de calor.
            </p>
        )}
        {visualizationMode === "multiple" &&
          selectedStructures.length > 0 &&
          selectedStructures.some(
            (path) => !verifiedHeatmapPaths.includes(path)
          ) && (
            <p className="heatmap-info">
              Las estructuras sin mapa de calor disponible
              se muestran con su material original.
            </p>
        )}
        {visualizationMode === "individual" &&
          modelPath &&
          !hasHeatmap && (
            <p className="heatmap-info">
              La estructura seleccionada no cuenta con un
              mapa de calor disponible.
            </p>
        )}
        {visualizationMode === "multiple" &&
          showHeatmap &&
          canShowHeatmap &&
          !selectedHeatmapStructure && (
            <p className="heatmap-info">
              Seleccioná una región de una estructura para
              consultar su valor de oclusión y su escala de colores.
            </p>
        )}
        
        {showHeatmap && canShowHeatmap && (visualizationMode === "individual" || (selectedHeatmapStructure && heatmapRange)) && (
          
          <div className="heatmap-legend">
            <div className="heatmap-legend-header">
              <p className="heatmap-legend-title">Escala de colores</p>

              <button
                type="button"
                className="heatmap-info-button"
                onClick={() => setShowHeatmapInfo((current) => !current)}
                aria-expanded={showHeatmapInfo}
              >
                ¿Qué significa?
              </button>
            </div>

            {visualizationMode === "multiple" &&
            selectedHeatmapStructure && (
              <p className="heatmap-legend-info">
                Estructura:{" "}
                {selectedHeatmapStructure
                  .replace("/shared/", "")
                  .replace(".stl", "")
                  .split("_")
                  .slice(2)
                  .join(" ")}
                {" - "}
                {selectedHeatmapStructure.includes("_left_")
                  ? "Izquierdo"
                  : "Derecho"}
              </p>
          )}
            <div className="heatmap-gradient" />

            
            
            <div className="heatmap-legend-labels">
              <span>
                Mínimo: {formatHeatmapValue(heatmapRange?.minimum)}
              </span>
              <span>
                Máximo: {formatHeatmapValue(heatmapRange?.maximum)}
              </span>
            </div>


            <p className="heatmap-legend-info">
              Los colores representan valores relativos del análisis
              de oclusión de NORAH.
            </p>
            
            {showHeatmapInfo && (
              <div className="heatmap-explanation">
                <p>
                  NORAH compara estructuras cerebrales de ambos hemisferios
                  con patrones de asimetría aprendidos a partir de sujetos sanos.
                </p>
                <p>
                  El mapa de calor se genera ocultando pequeñas regiones de
                  las imágenes y observando cómo cambia el índice NORAH.
                  Los colores más cálidos indican valores mayores de
                  contribución positiva dentro de la estructura visualizada.
                </p>
                <p>
                  Estos colores no representan directamente lesiones
                  ni permiten establecer un diagnóstico.
                </p>
              </div>
            )}

          </div>
        )}
        
        {showHeatmap &&
        canShowHeatmap &&
        selectedHeatmapValue !== null &&
        (visualizationMode === "individual" ||
          selectedStructures.includes(selectedHeatmapStructure)) && (
          <div className="heatmap-selected-value">
            <strong>Valor de la región seleccionada</strong>
            {visualizationMode === "multiple" &&
              selectedHeatmapStructure && (
                <p>
                  {selectedHeatmapStructure
                    .replace("/shared/", "")
                    .replace(".stl", "")
                    .split("_")
                    .slice(2)
                    .join(" ")}
                  {" - "}
                  {selectedHeatmapStructure.includes("_left_")
                    ? "Izquierdo"
                    : "Derecho"}
                </p>
            )}
            <p>{formatHeatmapValue(selectedHeatmapValue)}</p>
            <span>
              Promedio de los valores de oclusión de los
              tres vértices del triángulo seleccionado.
            </span>
          </div>
      )}
      </div>
      </div>

      <div className="structure-field">
        <label>Estructuras cerebrales</label>

        {patientStructures.length === 0 ? (
          <span>No hay estructuras disponibles</span>
        ) : (
          patientStructures.map((structure) => {
            const parts = structure.replace(".stl", "").split("_");
            const side = parts[1] === "left" ? "Izquierdo" : "Derecho";
            const structureName = parts.slice(2).join(" ");
            const path = `/shared/${structure}`;

            const isChecked =
              visualizationMode === "individual"
                ? modelPath === path
                : selectedStructures.includes(path);

            return (
              <label key={structure}>
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={() => {
                    if (visualizationMode === "individual") {
                      setModelPath(path);
                    } else {
                      handleStructureToggle(path);
                    }
                  }}
                />

                {structureName} - {side}
              </label>
            );
          })
        )}
      </div>

        <button type="button" onClick={loadStructures}>
          Actualizar estructuras
        </button>
      </div>
        <div className="connection">
          <QRCodeSVG value={phoneUrl} size={178} level="M" includeMargin />
          <div>
            <span className="label">Sala</span>
            <strong>{room}</strong>
            <p>Control móvil</p>
          </div>
        </div>

        <div className="status-grid">
          <Status label="WebSocket" value={status} />
          <Status label="Modelo" value={hasStl ? "STL" : "procedural"} />
          <Status label="Calibración" value={calibration ? "calibrado" : "pendiente"} />
          <Status label="Movimiento" value="orientación completa" />
          <Status label="Último dato" value={lastMotionAt ? lastMotionAt.toLocaleTimeString() : "sin señal"} />
          <Status label="Referencia" value={calibratedAt ? calibratedAt.toLocaleTimeString() : "sin calibrar"} />
          <Status label="Alpha" value={latestMotion ? latestMotion.alpha.toFixed(1) : "0.0"} />
          <Status label="Beta" value={latestMotion ? latestMotion.beta.toFixed(1) : "0.0"} />
          <Status label="Gamma" value={latestMotion ? latestMotion.gamma.toFixed(1) : "0.0"} />
        </div>

        <button className="icon-button" type="button" onClick={calibrate} disabled={!latestMotion}>
          <Crosshair size={18} />
          {calibration ? "Recalibrar" : "Calibrar"}
        </button>

        <button className="icon-button secondary" type="button" onClick={changeRoom}>
          <RotateCcw size={18} />
          Nueva sala
        </button>
      </aside>
    </main>
  );
}

function Status({ label, value }) {
  return (
    <div className="status">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function ControllerApp({ room }) {
  const [permission, setPermission] = useState("idle");
  const [motion, setMotion] = useState({ beta: 0, gamma: 0, alpha: 0 });
  const [sensorSupport, setSensorSupport] = useState({
    accelerometer: "checking",
    gyroscope: "checking",
  });
  const eventCountRef = useRef(0);
  const hasOrientationRef = useRef(false);
  const { send } = useJoystickSocket(room, () => {});

  useEffect(() => {
    Promise.all([readPermission("accelerometer"), readPermission("gyroscope")]).then(
      ([accelerometer, gyroscope]) => {
        setSensorSupport({
          accelerometer,
          gyroscope,
        });
      }
    );
  }, []);

  const start = async () => {
    eventCountRef.current = 0;
    hasOrientationRef.current = false;

    if (
      typeof DeviceOrientationEvent !== "undefined" &&
      typeof DeviceOrientationEvent.requestPermission === "function"
    ) {
      const result = await DeviceOrientationEvent.requestPermission();
      if (result !== "granted") {
        setPermission("denied");
        return;
      }
    }

    setPermission("waiting");
    window.setTimeout(() => {
      if (eventCountRef.current === 0) {
        setPermission("no events");
      }
    }, 1800);
  };

  const sendSensorMotion = (next) => {
    setMotion(next);
    eventCountRef.current += 1;
    setPermission("active");
    send(next);
  };

  useEffect(() => {
    if (!["waiting", "active", "no events"].includes(permission)) return undefined;

    const handleOrientation = (event) => {
      const next = {
        type: "motion",
        alpha: event.alpha || 0,
        beta: event.beta || 0,
        gamma: event.gamma || 0,
      };
      hasOrientationRef.current = true;
      sendSensorMotion(next);
    };
    const handleMotion = (event) => {
      if (hasOrientationRef.current) return;

      const acceleration = {
        x: event.accelerationIncludingGravity?.x || 0,
        y: event.accelerationIncludingGravity?.y || 0,
        z: event.accelerationIncludingGravity?.z || 0,
      };

      if (acceleration.x || acceleration.y || acceleration.z) {
        const beta = clamp((Math.atan2(acceleration.y, acceleration.z) * 180) / Math.PI, -90, 90);
        const gamma = clamp((Math.atan2(acceleration.x, acceleration.z) * 180) / Math.PI, -90, 90);
        sendSensorMotion(
          {
            type: "motion",
            alpha: motion.alpha || 0,
            beta,
            gamma,
          }
        );
      }
    };

    window.addEventListener("deviceorientation", handleOrientation);
    window.addEventListener("devicemotion", handleMotion);

    return () => {
      window.removeEventListener("deviceorientation", handleOrientation);
      window.removeEventListener("devicemotion", handleMotion);
    };
  }, [permission, send, motion.alpha]);

  return (
    <main className="controller">
      <section className="controller-card">
        <button className="primary-action" type="button" onClick={start}>
          <Gamepad2 size={20} />
          Activar sensores
        </button>

        <div className="status-grid">
          <Status label="Permiso" value={permission} />
          <Status label="Accelerometer" value={sensorSupport.accelerometer} />
          <Status label="Gyroscope" value={sensorSupport.gyroscope} />
        </div>
      </section>
    </main>
  );
}

function App() {
  const controllerMatch = window.location.pathname.match(/^\/controller\/([A-Za-z0-9_-]+)/);
  if (controllerMatch) {
    return <ControllerApp room={controllerMatch[1]} />;
  }

  return <DesktopApp />;
}

createRoot(document.getElementById("root")).render(<App />);
