import { DatabaseServiceProvider } from "@laratype/database";
import GoogleAuthServiceProvider from "../providers/GoogleAuthServiceProvider";
import RouteServiceProvider from "../providers/RouteServiceProvider";

export default [
  RouteServiceProvider,
  DatabaseServiceProvider,
  GoogleAuthServiceProvider,
];
