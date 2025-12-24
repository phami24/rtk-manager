import { AppRegistry } from 'react-native';
import App from './App';
import appJson from './app.json';

const appName = (appJson && (appJson.name || (appJson.expo && appJson.expo.name))) || 'rtkApp';

AppRegistry.registerComponent(appName, () => App);
