import { createApp } from 'vue';
import { tracker } from '@gkucmierz/analytics';
import { initTheme } from '@gkucmierz/nano-ui';
import App from './App.vue';
import './main.css';

initTheme();
tracker.init('code-lens', 'https://analytics.7u.pl');

createApp(App).mount('#app');
