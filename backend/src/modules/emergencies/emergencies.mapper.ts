import type {
  EmergencyCase,
  EmergencyTypeId,
  Severity,
  CaseStatus,
  AssignedAmbulance,
  Hospital,
  StatusEvent,
  RouteSegment,
} from '../../types/contract'

export function toEmergencyCase(
  row: any,
  historyRows: any[] = [],
  ambulanceRow?: any,
  hospitalRow?: any
): EmergencyCase {
  let ambulance: AssignedAmbulance | undefined
  if (ambulanceRow || row.assigned_ambulance_id) {
    const amb = ambulanceRow || row
    if (amb.amb_label || amb.label) {
      const driverFullName = amb.driver_name || amb.driver_full_name || ''
      const driverFirstName = driverFullName.trim().split(/\s+/)[0] || 'Driver'

      ambulance = {
        id: amb.amb_id || amb.ambulance_id || row.assigned_ambulance_id,
        label: amb.amb_label || amb.label,
        vehicleNumber: amb.amb_vehicle_number || amb.vehicle_number || '',
        driverFirstName,
        isTest: amb.amb_is_test !== undefined ? amb.amb_is_test : amb.is_test ?? false,
        lat: amb.amb_lat !== undefined && amb.amb_lat !== null ? Number(amb.amb_lat) : undefined,
        lng: amb.amb_lng !== undefined && amb.amb_lng !== null ? Number(amb.amb_lng) : undefined,
        lastLocationAt: amb.amb_last_location_at ? new Date(amb.amb_last_location_at).toISOString() : undefined,
      }
    }
  }

  let hospital: Hospital | undefined
  if (hospitalRow || row.hosp_name || row.hospital_name) {
    const h = hospitalRow || row
    const rawLat = h.hosp_lat !== undefined ? h.hosp_lat : h.lat
    const rawLng = h.hosp_lng !== undefined ? h.hosp_lng : h.lng
    const latNum = rawLat !== null && rawLat !== undefined && rawLat !== '' ? Number(rawLat) : NaN
    const lngNum = rawLng !== null && rawLng !== undefined && rawLng !== '' ? Number(rawLng) : NaN

    // Explicit coordinate validation: never allow null/missing values to become (0,0) via Number()
    if (Number.isFinite(latNum) && Number.isFinite(lngNum)) {
      hospital = {
        id: h.hosp_id || h.id || row.hospital_id,
        name: h.hosp_name || h.hospital_name || h.name,
        lat: latNum,
        lng: lngNum,
        address: h.hosp_address || h.address || undefined,
        phone: h.hosp_phone || h.phone || undefined,
        category: h.hosp_category || h.category || undefined,
        capacityStatus: (h.hosp_capacity_status || h.capacity_status || 'unknown') as any,
        beds: h.hosp_beds !== undefined ? h.hosp_beds : h.beds,
        icuBeds: h.hosp_icu_beds !== undefined ? h.hosp_icu_beds : h.icu_beds,
        lastUpdated: h.hosp_last_updated ? new Date(h.hosp_last_updated).toISOString() : undefined,
      }
    }
  }

  const history: StatusEvent[] = historyRows.map((h) => ({
    status: h.to_status as CaseStatus,
    at: new Date(h.changed_at).toISOString(),
    note: h.note || undefined,
  }))

  let routeA: RouteSegment | null = null
  let routeB: RouteSegment | null = null
  let routePolyline: [number, number][] | undefined = undefined

  if (row.route_polyline) {
    let polyData = row.route_polyline
    if (typeof polyData === 'string') {
      try {
        polyData = JSON.parse(polyData)
      } catch {
        polyData = null
      }
    }

    if (Array.isArray(polyData)) {
      routePolyline = polyData.map((pt: any): [number, number] =>
        Array.isArray(pt)
          ? [Number(pt[0]), Number(pt[1])]
          : [Number(pt.lat), Number(pt.lng)]
      )
    } else if (polyData && typeof polyData === 'object') {
      if (polyData.routeA) routeA = polyData.routeA
      if (polyData.routeB) routeB = polyData.routeB

      const st = row.status
      if (st === 'heading_to_hospital' && Array.isArray(polyData.routeB?.polyline)) {
        routePolyline = polyData.routeB.polyline
      } else if ((st === 'assigned' || st === 'en_route') && Array.isArray(polyData.routeA?.polyline)) {
        routePolyline = polyData.routeA.polyline
      } else if (st === 'reached_patient' || st === 'handed_over' || st === 'completed' || st === 'cancelled') {
        routePolyline = undefined
      } else if (Array.isArray(polyData.routeA?.polyline)) {
        routePolyline = polyData.routeA.polyline
      } else if (Array.isArray(polyData.polyline)) {
        routePolyline = polyData.polyline
      } else if (Array.isArray(polyData.geometry)) {
        routePolyline = polyData.geometry.map((pt: any): [number, number] =>
          Array.isArray(pt)
            ? [Number(pt[0]), Number(pt[1])]
            : [Number(pt.lat), Number(pt.lng)]
        )
      }
    }
  }

  return {
    id: row.case_code,
    caseCode: row.case_code,
    type: row.type as EmergencyTypeId,
    severity: row.severity as Severity,
    reporterName: row.reporter_name,
    reporterPhone: row.reporter_phone,
    description: row.description || undefined,
    pickup: {
      lat: Number(row.pickup_lat),
      lng: Number(row.pickup_lng),
      address: row.pickup_address || undefined,
    },
    status: row.status as CaseStatus,
    ambulance,
    hospital,
    hospitalReason: row.hospital_reason || undefined,
    etaMinutes: row.eta_minutes !== null ? Number(row.eta_minutes) : undefined,
    routeDistanceKm: row.route_distance_km != null ? Number(row.route_distance_km) : undefined,
    routePolyline,
    routeA,
    routeB,
    etaSource: row.eta_source || undefined,
    createdAt: new Date(row.created_at).toISOString(),
    history,
    cancelReason: row.cancel_reason || undefined,
    isDemo: Boolean(row.is_demo),
    source: row.source || undefined,
    callSessionId: row.call_session_id || undefined,
  }
}
