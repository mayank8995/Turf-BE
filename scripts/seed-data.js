// Dummy data for local development. Coordinates are fixed so seeding never calls the geocoder.

export const SEED_PASSWORD = 'Password@123';

export const users = [
  { key: 'owner1', name: 'Arjun Mehta', email: 'owner1@turf.test', phone: '9000000001', role: 'owner' },
  { key: 'owner2', name: 'Priya Nair', email: 'owner2@turf.test', phone: '9000000002', role: 'owner' },
  { key: 'player1', name: 'Rohan Das', email: 'player1@turf.test', phone: '9000000011', role: 'user' },
  { key: 'player2', name: 'Sneha Kulkarni', email: 'player2@turf.test', phone: '9000000012', role: 'user' },
  { key: 'player3', name: 'Kabir Singh', email: 'player3@turf.test', phone: '9000000013', role: 'user' },
];

// lat/lng are approximate real-world locations.
export const turfs = [
  {
    owner: 'owner1', name: 'Green Field Arena', sports: ['football', 'cricket'],
    address: 'Koregaon Park, Pune', city: 'Pune', lat: 18.5362, lng: 73.8940,
    pricePerHour: 1200, openingTime: '06:00', closingTime: '23:00',
  },
  {
    owner: 'owner1', name: 'Baner Sports Hub', sports: ['football', 'pickleball'],
    address: 'Baner Road, Baner, Pune', city: 'Pune', lat: 18.5590, lng: 73.7868,
    pricePerHour: 1000, openingTime: '05:00', closingTime: '22:00',
  },
  {
    owner: 'owner1', name: 'Kothrud Box Cricket', sports: ['cricket'],
    address: 'Karve Road, Kothrud, Pune', city: 'Pune', lat: 18.5074, lng: 73.8077,
    pricePerHour: 900, openingTime: '07:00', closingTime: '23:00',
  },
  {
    owner: 'owner2', name: 'Andheri Turf Club', sports: ['football'],
    address: 'Andheri West, Mumbai', city: 'Mumbai', lat: 19.1364, lng: 72.8296,
    pricePerHour: 1800, openingTime: '06:00', closingTime: '23:00',
  },
  {
    owner: 'owner2', name: 'Powai Racquet Centre', sports: ['badminton', 'tennis'],
    address: 'Hiranandani Gardens, Powai, Mumbai', city: 'Mumbai', lat: 19.1176, lng: 72.9060,
    pricePerHour: 700, openingTime: '06:00', closingTime: '22:00',
  },
  {
    owner: 'owner2', name: 'Indiranagar Hoops', sports: ['basketball', 'volleyball'],
    address: '100 Feet Road, Indiranagar, Bengaluru', city: 'Bengaluru', lat: 12.9719, lng: 77.6412,
    pricePerHour: 800, openingTime: '06:00', closingTime: '21:00',
  },
  {
    owner: 'owner2', name: 'Koramangala Kickoff', sports: ['football', 'cricket'],
    address: '5th Block, Koramangala, Bengaluru', city: 'Bengaluru', lat: 12.9352, lng: 77.6245,
    pricePerHour: 1500, openingTime: '06:00', closingTime: '23:00',
  },
  {
    owner: 'owner1', name: 'Old Ground (closed)', sports: ['football'],
    address: 'Hadapsar, Pune', city: 'Pune', lat: 18.5089, lng: 73.9260,
    pricePerHour: 600, openingTime: '06:00', closingTime: '20:00', isActive: false,
  },
];
