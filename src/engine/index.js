'use strict';
module.exports = {
  ...require('./backup'),
  ...require('./browse'),
  ...require('./restore'),
  ...require('./retention'),
  ...require('./replicate'),
  ...require('./recovery'),
  ...require('./paths'),
  Store: require('./store').Store,
};
