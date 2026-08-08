/**
 * Default sidebar section metadata (mirrors client/src/lib/fieldGroups.js).
 * Used when seeding the SQLite schema so fields extracted from points.json
 * get human labels, and as a fallback whenever a field has no stored label.
 */
export const DEFAULT_GROUPS = [
  {
    key: 'locationDetails',
    title: 'Stop Details',
    labels: {
      day: 'Day',
      date: 'Date',
      state: 'State',
      district: 'District',
      taluka: 'Taluka',
      startPoint: 'Start Point',
      endPoint: 'End Point',
      km: 'KM',
      restPoint1: 'Rest Point 1',
      restPoint2: 'Rest Point 2',
      nightHalt: 'Night Halt',
      routeStatus: 'Route Status',
      remarks: 'Remarks',
      sarpanchName: 'Sarpanch Name',
      sarpanchMobile: 'Sarpanch Mobile',
      talatiName: 'Talati Name',
      talatiMobile: 'Talati Mobile',
      gramPanchayatName: 'Gram Panchayat Name',
      panchayatAddress: 'Panchayat Address',
      cscCentreName: 'CSC Centre Name',
      cscOperatorName: 'CSC Operator Name',
      cscMobile: 'CSC Mobile',
      schoolName: 'School Name',
      principalName: 'Principal Name',
      principalMobile: 'Principal Mobile',
      collegeName: 'College Name',
      hospitalName: 'Hospital / PHC Name',
      hospitalContact: 'Hospital Contact',
      policeStation: 'Police Station',
      policeContact: 'Police Contact',
      localMediaName: 'Local Media Name',
      reporterName: 'Reporter Name',
      reporterMobile: 'Reporter Mobile',
      influencerName: 'Influencer Name',
      influencerMobile: 'Influencer Mobile',
      volunteerLead: 'Volunteer Lead',
      volunteerMobile: 'Volunteer Mobile',
      accommodationType: 'Accommodation Type',
      accommodationContact: 'Accommodation Contact',
      medicalSupport: 'Medical Support',
      localSponsor: 'Local Sponsor',
      meetingPlanned: 'Meeting Planned',
      nightHaltConfirmed: 'Night Halt Confirmed',
      socialMediaCoverage: 'Social Media Coverage',
    },
  },
  {
    key: 'district',
    title: 'District',
    labels: {
      districtCollectorName: 'District Collector Name',
      districtCollectorMobile: 'District Collector Mobile',
      localNgo: 'Local NGO',
      ngoContactPerson: 'NGO Contact Person',
      ngoMobile: 'NGO Mobile',
      labourChowk: 'Labour Chowk / Union',
      workerClusterType: 'Worker Cluster Type',
    },
  },
  {
    key: 'placeInfo',
    title: 'Place Info',
    labels: {
      placeName: 'Place',
      locality: 'Locality',
      city: 'City',
      district: 'District',
      state: 'State',
      postcode: 'Postcode',
      placeType: 'Place Type',
      country: 'Country',
      elevationM: 'Elevation (m)',
      distanceFromStartKm: 'Distance from Start (km)',
      nearOriginalStop: 'Near Original Stop',
    },
  },
  {
    key: 'transport',
    title: 'Transport & Vehicles',
    labels: {
      vehicleNumber: 'Vehicle Number',
    },
  },
  {
    key: 'ai_intelligence',
    title: 'AI Geo-Intelligence',
    labels: {
      geo_intel_data: 'Raw AI JSON Data',
    },
  },
]

export const DEFAULT_GROUP_MAP = Object.fromEntries(
  DEFAULT_GROUPS.map((g) => [g.key, g]),
)

/** Default label for a field key, or null when unknown. */
export function defaultLabel(groupKey, fieldKey) {
  return DEFAULT_GROUP_MAP[groupKey]?.labels?.[fieldKey] ?? null
}
