// Loaded only by the disposable integration test server.
const original = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url).startsWith('http://127.0.0.1:')) return original(url, options);
  if (String(url).startsWith('https://maps.googleapis.com/maps/api/geocode/json?'))
    return Response.json({status:'OK',results:[{formatted_address:'Museum entrance',types:['premise']}]});
  if (String(url) !== 'https://routes.googleapis.com/directions/v2:computeRoutes') throw Error('Unexpected external request');
  return Response.json({routes:[{distanceMeters:1112,duration:'300s',polyline:{encodedPolyline:'_p~iF~ps|U_ulLnnqC'}}]});
};
