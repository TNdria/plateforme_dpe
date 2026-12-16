import { Outlet } from "react-router-dom";
import Sidebar from "./Sidebar";
import Header from "./Header";

const AppLayout = () => {
  return (
    <div className="flex h-screen w-full bg-gradient-to-br from-background via-accent/30 to-secondary/5">
      <Sidebar />
      <div className="flex-1 flex flex-col overflow-hidden min-w-0 min-h-0">
        <Header />
        <main className="flex-1 min-h-0 overflow-auto overscroll-contain p-2 sm:p-4 lg:p-6 [scrollbar-gutter:stable]">
          <Outlet />
        </main>
      </div>
    </div>
  );
};

export default AppLayout;
