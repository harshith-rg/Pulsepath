import { useEffect } from 'react'
import { MapContainer, TileLayer, Marker, CircleMarker, Popup, useMap } from 'react-leaflet'
import L from 'leaflet'
import { createAmbulanceDivIcon, createHospitalDivIcon } from './map/svgMarkers'
import 'leaflet/dist/leaflet.css'

type Point={id:string;name:string;lat:number;lng:number;address?:string;distance?:number}
type Ambulance={id:string;name:string;lat:number;lng:number;status?:string}
const hospitalIcon = createHospitalDivIcon({ variant: 'directory' })
const userIcon = L.divIcon({ className: 'aidflow-user-marker', html: '<span>●</span>', iconSize: [22, 22], iconAnchor: [11, 11] })
const ambulanceIcon = createAmbulanceDivIcon({ variant: 'fleet' })
function Recenter({center,points,userLocation}:{center:[number,number];points:Point[];userLocation:boolean}){const map=useMap();useEffect(()=>{if(userLocation){map.setView(center,13);return}const valid=points.filter(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lng));if(valid.length>1){const bounds=L.latLngBounds(valid.map(p=>[p.lat,p.lng] as [number,number]));map.fitBounds(bounds,{padding:[28,28],maxZoom:13})}else if(valid.length===1){map.setView([valid[0].lat,valid[0].lng],14)}else{map.setView(center,11)}},[center,points,userLocation,map]);return null}
const DENSE_THRESHOLD=150
const popup=(p:Point)=><Popup><strong>{p.name}</strong><br/>{p.distance!==undefined?`${p.distance.toFixed(1)} km away`:p.address}<br/><a target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`}>Directions</a></Popup>
const canvasRenderer=L.canvas({padding:0.5})
export default function HospitalMap({points,center,userLocation,ambulances=[]}:{points:Point[];center:[number,number];userLocation:boolean;ambulances?:Ambulance[]}){return <div className="aidflow-map-wrap"><MapContainer center={center} zoom={12} scrollWheelZoom preferCanvas className="aidflow-map"><TileLayer attribution='Imagery &copy; Esri, Maxar, Earthstar Geographics' url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"/><Recenter center={center} points={points} userLocation={userLocation}/>{userLocation&&<Marker position={center} icon={userIcon}><Popup>Your current location</Popup></Marker>}{points.length>DENSE_THRESHOLD?points.map(p=><CircleMarker key={p.id} center={[p.lat,p.lng]} radius={6} renderer={canvasRenderer} pathOptions={{color:'#e7fbff',weight:2,fillColor:'#0b8e79',fillOpacity:1}}>{popup(p)}</CircleMarker>):points.map(p=><Marker key={p.id} position={[p.lat,p.lng]} icon={hospitalIcon}>{popup(p)}</Marker>)}{ambulances.map(a=><Marker key={a.id} position={[a.lat,a.lng]} icon={ambulanceIcon}><Popup><strong>{a.name}</strong><br/>{a.status||'Availability demo'}<br/><small>Illustrative fleet location, not live GPS</small></Popup></Marker>)}</MapContainer></div>}
