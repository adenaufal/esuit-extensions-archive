import { render } from 'preact';
import { applyBrand } from '../../ui/apply-brand';
import '../../ui/base.css';
import './style.css';
import { App } from './App';

applyBrand();
render(<App />, document.getElementById('app')!);
